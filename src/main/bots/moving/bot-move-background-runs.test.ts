import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../shared/bot-types'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentSessionRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionRecord } from '../../runtime/rpc/orchestration/callers/session.test-fixture'
import { BotLookAroundStore } from '../look-around/bot-look-around-store'
import { isCarriedBackgroundRun } from './bot-move-background-runs'
import { claudeTranscriptFileFor, type BotMoveChatAgent } from './bot-move-chats'
import { readBotMoveTranscripts } from './bot-move-source-chats'

const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
const LOOK = '22222222-2222-4222-8222-222222222222'
const TIDY_UP = '33333333-3333-4333-8333-333333333333'
const CLOSED = '44444444-4444-4444-8444-444444444444'
const BACKGROUND = '55555555-5555-4555-8555-555555555555'

const records = vi.hoisted((): { store: unknown } => ({ store: null }))
vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  async (original) => ({
    ...(await original<object>()),
    readAgentSessionRecordStore: () => records.store
  })
)
vi.mock('../workspaces/bot-home', async (original) => ({
  ...(await original<object>()),
  botHomeFolder: () => '/bots/mover'
}))

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-runs-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', folder)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

async function write(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

it('packs a bot’s chats with their place, never its Look around and Tidy-up runs', async () => {
  const ids = [HOME_CHAT, LOOK, TIDY_UP, CLOSED, BACKGROUND]
  const views = ids.map((id) => {
    const record = sessionRecord(id, { location: { workspaceId: folderWorkspaceKey('home-1') } })
    return agentSessionConversationView({
      ...record,
      providerHandleChain: record.providerHandleChain.map((link) => ({
        ...link,
        handle: claudeProviderHandle(id, null)
      }))
    })
  })
  for (const id of ids) {
    await write(claudeTranscriptFileFor(join(folder, 'projects'), '/bots/mover', id)!, '{}\n')
  }
  records.store = {
    getRecord: (id) => views.find((view) => view.sessionId === id) ?? null,
    listRecords: () => views,
    isSessionTabRetired: (id) => id !== HOME_CHAT,
    isSessionInBackground: (id) => id === BACKGROUND
  } satisfies AgentSessionRecordReader
  const lookAround = new BotLookAroundStore(
    { read: () => null, write: async () => {} },
    () => undefined
  )
  lookAround.update('bot-1', (state) => ({
    state: {
      ...state,
      runs: [{ sessionId: LOOK, startedAt: 1, endedAt: 2 }],
      tidyUp: { runs: [{ sessionId: TIDY_UP, startedAt: 1, endedAt: 2 }] }
    },
    result: undefined
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pack reads only these two of the runtime.
  const runtime = {
    parts: {
      bots: { lookAround },
      orchestration: {
        getOrchestrationDb: () => ({
          workerTerminals: { getWorkerTerminalResourceByProcessIncarnation: () => undefined },
          dispatchLookup: { hasRecordedStructuredWorkerSession: () => false }
        })
      }
    }
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pack reads only these fields of the bot.
  const bot = { id: 'bot-1', folderWorkspaceId: 'home-1', agent: 'claude', folder: 'mover' } as Bot

  const packed = await readBotMoveTranscripts(runtime, bot)
  expect(packed.map(({ sessionId, place }) => ({ sessionId, place }))).toEqual([
    { sessionId: HOME_CHAT, place: undefined },
    { sessionId: CLOSED, place: 'closed' },
    { sessionId: BACKGROUND, place: 'background' }
  ])
})

describe('a package that holds the runs unmarked', () => {
  const LOOK_PROMPT =
    'Look around: find what is waiting on your owner and suggest up to 3 next steps for their Suggestions list.'
  const TIDY_UP_PROMPT = 'Tidy-up: tidy your memory using your chats since your last tidy-up.'
  const ROLLOUT = 'sessions/2026/12/01/rollout-2026-12-01T00-00-00-a.jsonl.zst'

  type Turn = ['user' | 'assistant', string]
  const lines = (values: unknown[]) => values.map((value) => `${JSON.stringify(value)}\n`).join('')

  /** Each agent's own transcript of `turns`, where a package holds it. */
  const layouts: Record<BotMoveChatAgent, (turns: Turn[]) => Promise<void>> = {
    claude: (turns) =>
      write(
        join(folder, 'chat/c/transcript.jsonl'),
        lines([
          { type: 'summary', summary: 'x' },
          ...turns.map(([role, content], n) => ({
            type: role,
            uuid: `u${n}`,
            message: { role, content: [{ type: 'text', text: content }] }
          }))
        ])
      ),
    codex: (turns) =>
      write(
        join(folder, 'chat/c/codex', ROLLOUT),
        zstdCompressSync(
          Buffer.from(
            lines([
              { type: 'session_meta', payload: { id: 'a' } },
              ...turns.map(([role, message]) => ({
                type: 'event_msg',
                payload: { type: role === 'user' ? 'user_message' : 'agent_message', message }
              }))
            ])
          )
        )
      ),
    grok: (turns) =>
      write(
        join(folder, 'chat/c/session/chat_history.jsonl'),
        lines(turns.map(([type, content]) => ({ type, content })))
      ),
    droid: (turns) =>
      write(
        join(folder, 'chat/c/transcript.jsonl'),
        lines(
          turns.map(([role, text], n) => ({
            type: 'message',
            id: `m${n}`,
            message: { role, content: [{ type: 'text', text }] }
          }))
        )
      ),
    pi: (turns) => layouts.omp(turns),
    omp: (turns) =>
      write(
        join(folder, 'chat/c/transcript.jsonl'),
        lines(
          turns.map(([role, text], n) => ({
            type: 'message',
            id: `m${n}`,
            message: { role, content: [{ type: 'text', text }] }
          }))
        )
      ),
    kimi: async (turns) => {
      await write(join(folder, 'chat/c/session/state.json'), '{}')
      await write(
        join(folder, 'chat/c/session/agents/main/wire.jsonl'),
        lines(
          turns.map(([role, text], n) =>
            role === 'user'
              ? {
                  type: 'context.append_message',
                  message: {
                    id: `m${n}`,
                    role,
                    origin: { kind: 'user' },
                    content: [{ type: 'text', text }]
                  }
                }
              : {
                  type: 'context.append_loop_event',
                  event: { type: 'content.part', uuid: `m${n}`, part: { type: 'text', text } }
                }
          )
        )
      )
    }
  }

  it.each(['claude', 'codex', 'grok', 'droid', 'pi', 'omp', 'kimi'] as const)(
    'knows a %s run by its opening, and a chat that only quotes one later',
    async (agent) => {
      const chat = { sessionId: 'c', agent, codexRollouts: [ROLLOUT] }
      await layouts[agent]([
        ['user', LOOK_PROMPT],
        ['assistant', 'Nothing waits.']
      ])
      expect(await isCarriedBackgroundRun(folder, chat)).toBe(true)
      await layouts[agent]([['user', TIDY_UP_PROMPT]])
      expect(await isCarriedBackgroundRun(folder, chat)).toBe(true)
      await layouts[agent]([
        ['user', 'What does your look-around ask?'],
        ['assistant', 'This:'],
        ['user', LOOK_PROMPT]
      ])
      expect(await isCarriedBackgroundRun(folder, chat)).toBe(false)
    }
  )

  it('keeps a chat whose transcript can’t be read', async () => {
    expect(await isCarriedBackgroundRun(folder, { sessionId: 'gone', agent: 'claude' })).toBe(false)
  })
})
