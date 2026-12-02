// The Profile Manager's changes of a profile's serve that run in its own process: Keep running in
// the background, Stop and Start. See docs/fork/profiles-design.md, section 4.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KEEP_RUNNING_FILE } from '../../shared/app-profiles/app-profile-paths'
import type {
  AppProfileChange,
  AppProfileReply,
  AppProfileRow
} from '../../shared/app-profiles/app-profile-rules'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { startProfileServe } from './app-profile-serve-start'

type ServeChange = Extract<AppProfileChange, { kind: 'keep-running' | 'stop' | 'start' }>

async function runtimePid(userDataPath: string): Promise<number> {
  try {
    const runtime: unknown = JSON.parse(
      await readFile(getRuntimeMetadataPath(userDataPath), 'utf8')
    )
    return typeof runtime === 'object' && runtime !== null && 'pid' in runtime
      ? Number(runtime.pid)
      : Number.NaN
  } catch {
    return Number.NaN
  }
}

/**
 * Keep running in the background: the flag file in the profile's userData. Stop: a SIGTERM to the
 * profile's serve, which quits (its windows close) and exits cleanly, so a login job does not
 * restart it; the settings stay, so the next login starts it again. Start: as an app start does,
 * without a window. Not for the default app, a desktop app.
 */
export async function changeProfileServe(
  change: ServeChange,
  rows: readonly AppProfileRow[],
  deps: { start?: typeof startProfileServe; kill?: (pid: number) => void } = {}
): Promise<AppProfileReply> {
  const row = rows.find((candidate) => candidate.id === change.id)
  if (!row || row.id === 'default') {
    return { ok: false, error: { message: `No profile "${change.id}".` } }
  }
  if (change.kind === 'keep-running') {
    const flag = join(row.userDataPath, KEEP_RUNNING_FILE)
    if (change.enabled) {
      await mkdir(row.userDataPath, { recursive: true })
      await writeFile(flag, '')
    } else {
      await rm(flag, { force: true })
    }
    return { ok: true, result: { id: row.id, keepRunning: change.enabled } }
  }
  if (change.kind === 'start') {
    ;(deps.start ?? startProfileServe)(row, row.appPath)
    return { ok: true, result: { id: row.id } }
  }
  const pid = await runtimePid(row.userDataPath)
  if (!(pid > 0)) {
    return { ok: false, error: { message: `"${row.name}" has no running server.` } }
  }
  ;(deps.kill ?? ((target: number) => process.kill(target, 'SIGTERM')))(pid)
  return { ok: true, result: { id: row.id, pid } }
}
