import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fullExportChatProblem } from './bot-migration-full-check'
import {
  codexRolloutTwin,
  codexThreadIsElsewhere,
  rewoundCodexThreads
} from './bot-migration-full-codex'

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
async function write(path: string, text: string | Buffer = '{}\n'): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
  return path
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-bot-codex-'))
  vi.stubEnv('HOME', join(home, 'user'))
  vi.stubEnv('USERPROFILE', join(home, 'user'))
  vi.stubEnv('CODEX_HOME', home)
  vi.stubEnv('CODEX_SQLITE_HOME', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', join(home, 'user-data'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('knows a rewound chat by its second file, wherever the first one is', async () => {
  await write(rollout('01', THREAD))
  expect((await rewoundCodexThreads()).has(THREAD)).toBe(false)
  await write(rollout('02', `${THREAD}_${LEAF}`))
  expect((await rewoundCodexThreads()).has(THREAD)).toBe(true)
})

it('keeps the longer conversation when Codex compressed one of the two', async () => {
  const carried = await write(join(home, 'carried.jsonl'), 'one\n')
  const destination = rollout('01', THREAD)
  expect(await codexRolloutTwin(carried, destination)).toBe('free')
  await write(`${destination}.zst`, zstdCompressSync(Buffer.from('one\ntwo\n')))
  expect(await codexRolloutTwin(carried, destination)).toBe('held')
  await write(`${destination}.zst`, zstdCompressSync(Buffer.from('else\n')))
  expect(await codexRolloutTwin(carried, destination)).toBe('other')
  await write(`${destination}.zst`, 'not compressed')
  expect(await codexRolloutTwin(carried, destination)).toBe('other')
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

it('refuses a small compressed conversation that holds an entry too long to read', async () => {
  const chat = {
    sessionId: 'chat-long',
    providerSessionId: THREAD,
    agent: 'codex' as const,
    home: false,
    codexRollouts: [`rollout-${THREAD}.jsonl.zst`]
  }
  const path = `chat/chat-long/codex/${chat.codexRollouts[0]}`
  const bytes = zstdCompressSync(Buffer.alloc(33 * 1024 * 1024, 'a'))
  await write(join(home, path), bytes)
  const files = [{ path, role: 'chat' as const, size: bytes.length, sha256: '' }]
  expect(
    await fullExportChatProblem(chat, { agent: 'codex', staging: home, manifest: { files } })
  ).toBe('its conversation holds an entry over 32 MiB')
})

it('refuses a Kimi chat whose state names a history outside its folder', async () => {
  const chat = {
    sessionId: 'chat-kimi',
    providerSessionId: 'conv-1',
    agent: 'kimi' as const,
    home: false
  }
  const problem = async (agentId: string) => {
    const agents = { [agentId]: { type: 'main' } }
    await write(join(home, 'chat/chat-kimi/session/state.json'), JSON.stringify({ agents }))
    return fullExportChatProblem(chat, { agent: 'kimi', staging: home, manifest: { files: [] } })
  }
  expect(await problem('lead')).toBeNull()
  expect(await problem('../../../../..')).toBe('its conversation is not in the file')
})
