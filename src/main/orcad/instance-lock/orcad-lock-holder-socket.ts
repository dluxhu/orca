// A same-boot holder in another PID namespace (a container) is invisible in /proc, but shares this kernel.
import { lstat, statfs } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  acquireOrcadInstanceLock,
  ORCAD_LOCK_FILE_NAME,
  type OrcadInstanceLockHooks
} from './orcad-instance-lock'
import type { OrcadInstanceLock } from './orcad-instance-lock-hold'
import { readBoundedLockFileAsync } from './orcad-instance-lock-reclaim'
import { parseOrcadInstanceLockRecord, type OrcadLockRecord } from './orcad-instance-lock-record'
import { filesystemTypeIsLocalDisk, orcadDataRootId } from './orcad-data-root-locality'
import { probeOrcadEndpoint, type OrcadEndpointProbe } from './orcad-endpoint-probe'
import {
  currentOrcadPeerMachine,
  isSameBootForeignLinuxPidNamespace,
  type OrcadPeerMachine
} from './orcad-lock-holder-locality'
import { readRuntimeMetadataAsync } from '../../runtime/rpc/server/runtime-metadata'
import { RUNTIME_SOCKET_NAME_REGEX } from '../../runtime/rpc/server/runtime-rpc-socket-metadata'

/**
 * Whether the holder's own runtime socket proves it ended. Call only for a lock from this boot: within
 * one kernel a socket file on a local filesystem reaches its listener from any namespace, even a paused
 * one, and a clean close unlinks it. So a socket file left with no listener outlived its process.
 * Anything unread, relocated or not yet published proves nothing.
 */
export async function orcadLockHolderSocketIsDead(
  dataRoot: string,
  holder: OrcadLockRecord,
  probe: (endpoint: string) => Promise<OrcadEndpointProbe>
): Promise<boolean> {
  try {
    // Sandboxed or remote filesystems can show the file without reaching its listener.
    if (!filesystemTypeIsLocalDisk('linux', (await statfs(dataRoot)).type, () => null)) {
      return false
    }
    const metadata = await readRuntimeMetadataAsync(dataRoot)
    // Containers repeat PIDs, so an earlier run's record can name this holder's PID.
    if (
      metadata?.pid !== holder.pid ||
      !(metadata.startedAt >= Date.parse(holder.acquiredAt)) ||
      !Array.isArray(metadata.transports)
    ) {
      return false
    }
    const endpoint = metadata.transports.find(({ kind }) => kind === 'unix')?.endpoint
    if (!endpoint) {
      return false
    }
    const name = basename(endpoint)
    if (RUNTIME_SOCKET_NAME_REGEX.exec(name)?.[1] !== String(holder.pid)) {
      return false
    }
    // The volume may be mounted at another path here.
    const socket = join(dataRoot, name)
    // Stat last: a missing file also probes silent.
    return (await probe(socket)) === 'silent' && (await lstat(socket)).isSocket()
  } catch {
    return false
  }
}

/** Nonce of the lock a killed container left; null when its holder is not proven dead. */
export async function endedContainerLockNonce(
  dataRoot: string,
  self: OrcadPeerMachine = currentOrcadPeerMachine()
): Promise<string | null> {
  const holder = parseOrcadInstanceLockRecord(
    (await readBoundedLockFileAsync(join(dataRoot, ORCAD_LOCK_FILE_NAME))) ?? ''
  )
  return holder &&
    isSameBootForeignLinuxPidNamespace(holder, self) &&
    // Through another layer of the same folder a live listener reads as gone.
    !!holder.dataRootId &&
    holder.dataRootId === orcadDataRootId(dataRoot) &&
    (await orcadLockHolderSocketIsDead(dataRoot, holder, probeOrcadEndpoint))
    ? holder.nonce
    : null
}

/** A killed container never releases its lock, so its replacement takes over that one record. */
export async function acquireOrcadServerLock(
  dataRoot: string,
  hooks: OrcadInstanceLockHooks
): Promise<OrcadInstanceLock> {
  const endedNonce = await endedContainerLockNonce(dataRoot)
  return acquireOrcadInstanceLock(dataRoot, {
    ...hooks,
    reclaimConfirmed: (record, role) => role === 'holder' && record.nonce === endedNonce
  })
}
