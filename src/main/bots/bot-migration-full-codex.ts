// Which rollout Codex goes on with for a thread, on either side of a full export: Codex looks a thread
// up by its id in its whole home, and after a rewind goes on in a second file under the same id.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { rolloutTwinPath } from '../codex/history/rollouts/codex-rollout-compressed-twin'
import { parseCodexRolloutThreadId } from '../codex/history/rollouts/codex-rollout-thread-id'
import { listCodexSessionRolloutFilesIncrementally } from '../codex/history/rollouts/codex-session-file-listing'
import { findCodexThreadRollout } from '../codex/history/rollouts/codex-store-rollout'
import { hostCodexSessionsDirs } from '../native-chat/session-file-resolver'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../native-chat/transcript-streaming/transcript-zstd-decompression'

/** The threads that were rewound in any Codex home here, by id in lower case. The file named after
 *  such a thread holds its old history, and a chat that changed accounts leaves one behind. */
export async function rewoundCodexThreads(): Promise<ReadonlySet<string>> {
  const rewound = new Set<string>()
  for (const sessions of hostCodexSessionsDirs()) {
    for await (const path of listCodexSessionRolloutFilesIncrementally(sessions, {
      batchSize: 256,
      yieldMs: 0
    })) {
      const rollout = parseCodexRolloutThreadId(path)
      if (rollout && rollout.segmentId !== rollout.threadId) {
        rewound.add(rollout.threadId)
      }
    }
  }
  return rewound
}

/** A rollout's place in its home, the same for the file Codex compressed. */
const placeInHome = (rollout: string): string =>
  rollout
    .split(/[\\/]/)
    .slice(-5)
    .join('/')
    .replace(/\.zst$/, '')

/** Whether Codex here would continue another file than those the chat brings to `destinations`. */
export async function codexThreadIsElsewhere(
  threadId: string,
  destinations: readonly string[]
): Promise<boolean> {
  const [own] = destinations
  if (own === undefined) {
    return false
  }
  // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
  const store = join(resolve(own, '../../../../..'), 'sessions')
  const now = await findCodexThreadRollout(store, threadId, { launchEnv: process.env })
  return now !== null && !destinations.some((path) => placeInHome(path) === placeInHome(now))
}

const MAX_HISTORY_BYTES = 2 * 1024 ** 3

/** A history's bytes, decompressed up to the limit. */
export function historyStream(path: string): Readable {
  const raw = createReadStream(path)
  return isZstdTranscriptPath(path) ? zstdTranscriptStream(raw, MAX_HISTORY_BYTES) : raw
}

/** The first `limit` bytes of a history, compressed or not. */
async function historyStart(
  path: string,
  limit = Infinity
): Promise<{ sha256: string; bytes: number }> {
  const digest = createHash('sha256')
  let bytes = 0
  for await (const chunk of historyStream(path)) {
    const text: Buffer = chunk
    const part = text.subarray(0, limit - bytes)
    digest.update(part)
    bytes += part.length
    if (bytes >= limit) {
      break
    }
  }
  return { sha256: digest.digest('hex'), bytes }
}

/** Codex keeps a cold rollout compressed, and reads one form only. Whether the other form of
 *  `destination` is here instead: `held` with all of `carried` and maybe more, or `other`. */
export async function codexRolloutTwin(
  carried: string,
  destination: string
): Promise<'free' | 'held' | 'other'> {
  const isFile = async (path: string) => (await stat(path).catch(() => null))?.isFile() ?? false
  const twin = rolloutTwinPath(destination)
  if ((await isFile(destination)) || !(await isFile(twin))) {
    return 'free'
  }
  try {
    const own = await historyStart(carried)
    return own.bytes > 0 && (await historyStart(twin, own.bytes)).sha256 === own.sha256
      ? 'held'
      : 'other'
  } catch {
    return 'other'
  }
}
