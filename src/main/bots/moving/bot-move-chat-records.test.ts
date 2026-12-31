import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { serializeJournalRow } from '../../native-chat/agent-session-journal/durable-rows/journal-row-encoding'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  botMoveRecordsHere,
  parseBotMoveRecordRows,
  replacementOfRow
} from './bot-move-chat-records'
import {
  botMovedNote,
  readBotMoveChatRecords,
  readBotMoveRecordRows
} from './bot-move-chat-records-runtime'
import { repairBotMoveChat } from './bot-move-chat-repair'

const CLAUDE = 'conversation-1'
const UPLOAD = '11111111-2222-3333-4444-555555555555'
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-move-records-'))
})
afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  rmSync(root, { recursive: true, force: true })
})

type Database = Awaited<ReturnType<typeof openTestAgentSessionDatabase>>
const openChat = (database: Database, sessionId: string) =>
  SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle(CLAUDE, null)
    }
  })

const claude = (uuid: string): AgentJournalItemIdentity => ({
  provider: 'claude',
  sessionId: CLAUDE,
  uuid
})
const orca = (clientMessageId: string): AgentJournalItemIdentity => ({
  provider: 'orca',
  clientMessageId
})
const TURN: AgentJournalItemIdentity = {
  provider: 'legacy',
  agent: 'claude',
  sessionId: CLAUDE,
  recordId: 'turn-1'
}
const inTurn: AgentJournalTurnScope = {
  kind: 'turn',
  turnItemId: `legacy:claude:${CLAUDE}:turn-1`
}
const reply = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  state: 'completed',
  blocks: [{ type: 'text', text }]
})

/** A chat of the old bot: one turn with a tool call, an item note, and a question still open. */
async function oldChat(database: Database) {
  const journal = await openChat(database, 'old-chat')
  const add = (
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    at: number,
    turnScope: AgentJournalTurnScope = { kind: 'thread' }
  ) => journal.appendItem(identity, body, { fence: 1, turnScope, observedAt: at })
  await add(
    claude('ask-1'),
    {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorDelivery: {
        account: 'acct',
        conversation: { source: 'slack', externalId: 'C1' },
        deliveryId: 'd1'
      },
      blocks: [{ type: 'text', text: `See "/old/store/agent-session-attachments/${UPLOAD}/a.png"` }]
    },
    10
  )
  await add(
    TURN,
    {
      kind: 'turn',
      turnId: 't1',
      state: 'completed',
      userItemId: `claude:${CLAUDE}:ask-1`,
      startedAt: 11,
      completedAt: 19
    },
    11
  )
  await add(
    orca('claude-tool:1'),
    {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'ls' },
      callId: 'c1',
      state: 'completed',
      output: { head: 'x'.repeat(40_000), byteLength: 40_000, digest: 'd', truncated: false }
    },
    12,
    inTurn
  )
  await add(claude('block:m1:0'), reply('It is done.'), 13, inTurn)
  await add(
    orca('note-1'),
    {
      kind: 'bot-item-note',
      noteId: 'note-1',
      by: { kind: 'chat', chatId: 'old-chat', title: null },
      entries: [{ uid: 'old-uid', number: 7, title: 'Fix', status: 'planned', event: 'made' }]
    },
    14
  )
  await add(
    orca('question-1'),
    {
      kind: 'question',
      question: 'Go on?',
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    15,
    inTurn
  )
  await add(claude('block:m2:0'), reply('An answer after the package went out.'), 99)
  return journal
}

const recordsOf = async (database: Database) =>
  await readBotMoveRecordRows(
    await oldChat(database),
    { uploadRoot: '/old/store/agent-session-attachments', home: '/old/home' },
    50
  )

/** The new computer's chat after an earlier move: rebuilt rows, the long note, then a new turn. */
async function movedChat(database: Database, replyText = 'It is done.') {
  const journal = await openChat(database, 'new-chat')
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: [claude('ask-1'), claude('m1')].map((identity, index) => ({
      identity,
      body: reply(index === 0 ? '' : replyText),
      ownerFence: 0
    }))
  })
  await journal.appendItem(
    orca('bot-move:move-1'),
    { kind: 'status', text: 'Moved from Old. Orca’s own entries…' },
    { fence: 1, turnScope: { kind: 'thread' } }
  )
  await journal.appendItem(claude('ask-2'), reply('Later question'), {
    fence: 2,
    observedAt: 200,
    turnScope: { kind: 'thread' }
  })
  await journal.appendItem(claude('block:m9:0'), reply('Later answer'), {
    fence: 2,
    observedAt: 201,
    turnScope: { kind: 'thread' }
  })
  return journal
}

async function shown(journal: SqlAgentSessionJournal) {
  const rows: { id: string; body: AgentJournalItemBody; at: number; scope: unknown }[] = []
  await journal.reads.visitItems(
    { kinds: ['message', 'turn', 'tool-call', 'question', 'status', 'bot-item-note'] },
    (id, _sequence, body, by, item) => {
      rows.push({ id, body, at: item.observedAt, scope: by.turnScope })
    }
  )
  return rows
}

// Stands in for the installed host: the calls under test are the journal's own.
const hostOf = (journal: SqlAgentSessionJournal) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repair calls only these three members.
  ({
    conversation: async () => ({ journal }),
    serialize: async (_id: string, run: () => Promise<unknown>) => await run(),
    deps: { store: { getConversation: () => ({ currentFence: 2 }) } }
  }) as unknown as Parameters<typeof repairBotMoveChat>[0]

const here = (rows: Awaited<ReturnType<typeof recordsOf>>) => [
  ...botMoveRecordsHere(rows, {
    oldHome: '/old/home',
    newHome: '/new/home',
    separator: '/',
    ids: { 'old-chat': 'new-chat', 'old-uid': 'new-uid' },
    numbers: { 7: 3 }
  }),
  botMovedNote('move-1', 'Old', 15)
]

it('shows the old chat’s rows on the new computer, with nothing of the old one left to act', async () => {
  const database = await openTestAgentSessionDatabase(root)
  const rows = await recordsOf(database)
  const journal = await movedChat(database)
  const backup = join(root, 'backup.jsonl')
  const moved = here(parseBotMoveRecordRows(rows.map(serializeJournalRow).join('\n'))!)

  const result = await repairBotMoveChat(hostOf(journal), 'new-chat', {
    mode: 'apply',
    moved,
    backup
  })
  expect(result).toEqual({ sessionId: 'new-chat', outcome: 'change', from: 3, to: 7, kept: 2 })

  const after = await shown(journal)
  expect(after.map(({ id, at }) => [id, at])).toEqual([
    [`claude:${CLAUDE}:ask-1`, 10],
    [`legacy:claude:${CLAUDE}:turn-1`, 11],
    ['orca:claude-tool%3A1', 12],
    [`claude:${CLAUDE}:block%3Am1%3A0`, 13],
    ['orca:note-1', 14],
    ['orca:question-1', 15],
    ['orca:bot-move%3Amove-1', 15],
    [`claude:${CLAUDE}:ask-2`, 200],
    [`claude:${CLAUDE}:block%3Am9%3A0`, 201]
  ])
  expect(after[0]!.body).toEqual({
    kind: 'message',
    role: 'user',
    origin: 'connector',
    blocks: [{ type: 'text', text: `See "/new/home/moved-attachments/${UPLOAD}/a.png"` }]
  })
  expect(after[2]!.scope).toEqual(inTurn)
  expect(after[2]!.body).toMatchObject({ output: { head: 'x'.repeat(40_000), truncated: false } })
  expect(after[4]!.body).toMatchObject({
    by: { chatId: 'new-chat' },
    entries: [{ uid: 'new-uid', number: 3 }]
  })
  expect(after[5]!.body).toMatchObject({ resolution: { state: 'cancelled' } })
  expect(after[6]!.body).toEqual({ kind: 'status', text: 'Moved from Old.' })

  // Again: nothing to do. Undone: the rebuilt part is back, and what came later never moved.
  const again = { mode: 'apply', moved, backup } as const
  expect(await repairBotMoveChat(hostOf(journal), 'new-chat', again)).toEqual({
    sessionId: 'new-chat',
    outcome: 'unchanged'
  })
  expect(await shown(journal)).toEqual(after)
  const saved = (await readBotMoveChatRecords(backup))!.map(replacementOfRow)
  await repairBotMoveChat(hostOf(journal), 'new-chat', { mode: 'undo', moved: saved, backup })
  const undone = await shown(journal)
  expect(undone.map(({ id }) => id)).toEqual([
    `claude:${CLAUDE}:ask-1`,
    `claude:${CLAUDE}:m1`,
    'orca:bot-move%3Amove-1',
    `claude:${CLAUDE}:ask-2`,
    `claude:${CLAUDE}:block%3Am9%3A0`
  ])
  expect(undone[2]!.body).toMatchObject({ text: 'Moved from Old. Orca’s own entries…' })
  expect(undone.slice(3)).toEqual(after.slice(7))
})

it('leaves a chat alone on a dry run, a mismatch, a running turn or a write in between', async () => {
  const database = await openTestAgentSessionDatabase(root)
  const moved = here(await recordsOf(database))
  const journal = await movedChat(database)
  const backup = join(root, 'backup.jsonl')
  const before = await shown(journal)
  const repair = (mode: 'check' | 'apply', records = moved) =>
    repairBotMoveChat(hostOf(journal), 'new-chat', { mode, moved: records, backup })

  expect(await repair('check')).toMatchObject({ outcome: 'change', from: 3, to: 7, kept: 2 })
  const other = moved.map((item) =>
    item.body.kind === 'message' && item.body.role === 'assistant'
      ? { ...item, body: reply('Another chat’s reply') }
      : item
  )
  expect(await repair('apply', other)).toMatchObject({ outcome: 'refused' })
  expect(() => readFileSync(backup)).toThrow()
  await expect(
    journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 2,
      items: moved,
      expectedSequence: journal.physicalCursor().sequence - 1
    })
  ).rejects.toThrow('lost to a newer write')
  expect(await shown(journal)).toEqual(before)

  await journal.appendItem(
    { ...TURN, recordId: 'turn-2' },
    { kind: 'turn', turnId: 't2', state: 'running', startedAt: 300 },
    { fence: 2, observedAt: 300, turnScope: { kind: 'thread' } }
  )
  const running = await shown(journal)
  expect(await repair('apply')).toMatchObject({ outcome: 'refused' })
  expect(await shown(journal)).toEqual(running)
})

it('refuses a records file from a newer Orca, or one cut short, whole', async () => {
  const rows = (await recordsOf(await openTestAgentSessionDatabase(root))).map(serializeJournalRow)
  expect(parseBotMoveRecordRows(rows.join('\n'))).toHaveLength(6)
  expect(parseBotMoveRecordRows(rows.join('\n').slice(0, -20))).toBeNull()
  const newer = JSON.stringify({ ...JSON.parse(rows[1]!), v: 99 })
  expect(parseBotMoveRecordRows([rows[0], newer, rows[2]].join('\n'))).toBeNull()
  const unknown = JSON.stringify({ ...JSON.parse(rows[1]!), somethingNew: true })
  expect(parseBotMoveRecordRows([rows[0], unknown, rows[2]].join('\n'))).toBeNull()
})
