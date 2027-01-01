import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionRecord } from '../runtime/rpc/orchestration/callers/session.test-fixture'
import { asRuntime, HOME_FOLDER_ID, makeBot } from './chats/bot-finished-chat-close.test-fixture'
import { BotLookAroundStore } from './look-around/bot-look-around-store'
import { exportFullBot } from './bot-migration-full-export'
import { claudeTranscriptFileFor } from './moving/bot-move-chats'

const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
const LOOK = '22222222-2222-4222-8222-222222222222'
const TIDY_UP = '33333333-3333-4333-8333-333333333333'
const NEW_LOOK = '44444444-4444-4444-8444-444444444444'
const LOST_CHAT = '55555555-5555-4555-8555-555555555555'

const here = vi.hoisted((): { home: string; store: unknown } => ({ home: '', store: null }))
vi.mock('./hosts/bot-structured-host', async (original) => ({
  ...(await original<object>()),
  requireStructuredHost: async () => ({})
}))
vi.mock(
  '../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  async (original) => ({
    ...(await original<object>()),
    readAgentSessionRecordStore: () => here.store
  })
)
vi.mock('./workspaces/bot-home', async (original) => ({
  ...(await original<object>()),
  botHomeFolder: () => here.home
}))

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-bot-export-'))
  here.home = join(root, 'atlas')
  await mkdir(here.home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('leaves Look around and Tidy-up runs out, unnamed, and names a chat it can’t find', async () => {
  const views = [HOME_CHAT, LOOK, TIDY_UP, NEW_LOOK, LOST_CHAT].map((id) => {
    const record = sessionRecord(id, {
      location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) }
    })
    return agentSessionConversationView({
      ...record,
      providerHandleChain: record.providerHandleChain.map((link) => ({
        ...link,
        handle: claudeProviderHandle(id, null)
      }))
    })
  })
  here.store = {
    getRecord: (id) => views.find((view) => view.sessionId === id) ?? null,
    listRecords: () => views
  } satisfies AgentSessionRecordReader
  // Orca keeps no transcript of a new look.
  for (const id of [HOME_CHAT, LOOK, TIDY_UP]) {
    const path = claudeTranscriptFileFor(join(root, 'projects'), here.home, id)!
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{}\n')
  }
  const lookAround = new BotLookAroundStore(
    { read: () => null, write: async () => {} },
    () => undefined
  )
  const bot = { ...makeBot(HOME_CHAT), agent: 'claude' as const }
  lookAround.update(bot.id, (state) => ({
    state: {
      ...state,
      runs: [LOOK, NEW_LOOK].map((sessionId) => ({ sessionId, startedAt: 1, endedAt: 2 })),
      tidyUp: { runs: [{ sessionId: TIDY_UP, startedAt: 1, endedAt: 2 }] }
    },
    result: undefined
  }))
  const runtime = asRuntime({
    parts: {
      orchestration: {
        getOrchestrationDb: () => ({
          workerTerminals: { getWorkerTerminalResourceByProcessIncarnation: () => undefined },
          dispatchLookup: { hasRecordedStructuredWorkerSession: () => false }
        })
      },
      host: { requireStore: () => ({}) },
      bots: {
        lookAround,
        botItems: {
          store: () => ({ exportMoveRows: () => ({ items: [], links: [], events: [] }) })
        },
        botWork: { moveStore: () => ({ exportMoveRows: () => [] }) }
      }
    }
  })

  const { report } = await exportFullBot(runtime, bot, join(root, 'atlas.orcabot'), false)
  expect(report.chats).toBe(1)
  expect(report.leftOut.filter((line) => line.startsWith('Chat '))).toEqual([
    `Chat ${LOST_CHAT}: its conversation was not found, or this agent has no export`
  ])
})
