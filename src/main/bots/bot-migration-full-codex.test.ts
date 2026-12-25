import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { codexThreadIsElsewhere, isRewoundCodexChat } from './bot-migration-full-codex'

// The real indexed lookup, without the worker transport.
vi.mock('../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async () => {
  const { readCodexGoneRunRollout } =
    await import('../foreign-sqlite-readers/readers/codex-gone-run-rollout')
  return {
    readCodexGoneRunRolloutFromWorker: (
      codexHomePath: string,
      sqliteHomeEnv: string | null,
      threadId: string
    ) => readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
  }
})

const THREAD = '00000000-0000-7000-8000-000000000001'
const LEAF = '00000000-0000-7000-8000-000000000002'
let home: string

const rollout = (day: string, id: string) =>
  join(home, 'sessions', '2026', '12', day, `rollout-2026-12-${day}T10-00-00-${id}.jsonl`)
async function write(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '{}\n')
  return path
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-bot-codex-'))
  vi.stubEnv('HOME', join(home, 'user'))
  vi.stubEnv('USERPROFILE', join(home, 'user'))
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('CODEX_SQLITE_HOME', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', join(home, 'user-data'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('knows a rewound chat by the file Codex goes on in', async () => {
  const first = await write(rollout('01', THREAD))
  expect(await isRewoundCodexChat(first, THREAD)).toBe(false)
  const leaf = await write(rollout('02', `${THREAD}_${LEAF}`))
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
    db.prepare('INSERT INTO threads VALUES (?, ?)').run(THREAD, leaf)
  } finally {
    db.close()
  }
  expect(await isRewoundCodexChat(first, THREAD)).toBe(true)
})

it('finds a conversation of this computer that an import would continue instead of its own', async () => {
  const own = rollout('01', THREAD)
  expect(await codexThreadIsElsewhere(THREAD, [own])).toBe(false)
  await write(own)
  expect(await codexThreadIsElsewhere(THREAD, [own])).toBe(false)
  expect(await codexThreadIsElsewhere(THREAD, [`${own}.zst`])).toBe(false)
  expect(await codexThreadIsElsewhere(THREAD, [rollout('02', THREAD)])).toBe(true)
  expect(await codexThreadIsElsewhere(THREAD, [rollout('01', `${THREAD}-0`)])).toBe(true)
})
