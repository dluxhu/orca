// Which rollout Codex goes on with for a thread, on either side of a full export: Codex looks a thread
// up by its id in its whole home, and after a rewind goes on in a second file under the same id.
import { join, resolve } from 'node:path'
import { findCodexThreadRollout } from '../codex/history/rollouts/codex-store-rollout'
import { parseCodexRolloutThreadId } from '../codex/history/rollouts/codex-rollout-thread-id'

/** `<home>/<sessions|archived_sessions>/<yyyy>/<mm>/<dd>/rollout-*.jsonl` */
const codexHomeOf = (rollout: string): string => resolve(rollout, '../../../../..')

const rolloutNow = (codexHome: string, threadId: string): Promise<string | null> =>
  findCodexThreadRollout(join(codexHome, 'sessions'), threadId, {
    launchEnv: process.env
  })

/** Whether the chat was rewound: `rollout`, the file named after its thread, holds the old history. */
export async function isRewoundCodexChat(rollout: string, threadId: string): Promise<boolean> {
  const now = await rolloutNow(codexHomeOf(rollout), threadId)
  const named = now === null ? null : parseCodexRolloutThreadId(now)
  return named !== null && named.segmentId !== named.threadId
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
  const now = own === undefined ? null : await rolloutNow(codexHomeOf(own), threadId)
  return now !== null && !destinations.some((path) => placeInHome(path) === placeInHome(now))
}
