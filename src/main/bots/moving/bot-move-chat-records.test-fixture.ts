// The chats the bot-move history tests share: an old bot's, and the one an earlier move rebuilt.
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import type { openTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { botMoveRecordsHere } from './bot-move-chat-records'
import { botMovedNote, readBotMoveRecordRows } from './bot-move-chat-records-runtime'
import type { repairBotMoveChat } from './bot-move-chat-repair'

export const CLAUDE = 'conversation-1'
export const UPLOAD = '11111111-2222-3333-4444-555555555555'
export type Database = Awaited<ReturnType<typeof openTestAgentSessionDatabase>>
export const openChat = (database: Database, sessionId: string) =>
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

export const claude = (uuid: string): AgentJournalItemIdentity => ({
  provider: 'claude',
  sessionId: CLAUDE,
  uuid
})
export const orca = (clientMessageId: string): AgentJournalItemIdentity => ({
  provider: 'orca',
  clientMessageId
})
export const TURN = {
  provider: 'legacy',
  agent: 'claude',
  sessionId: CLAUDE,
  recordId: 'turn-1'
} satisfies AgentJournalItemIdentity
export const inTurn: AgentJournalTurnScope = {
  kind: 'turn',
  turnItemId: `legacy:claude:${CLAUDE}:turn-1`
}
export const reply = (text: string): AgentJournalItemBody => ({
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

export const recordsOf = async (database: Database) =>
  await readBotMoveRecordRows(
    await oldChat(database),
    { uploadRoot: '/old/store/agent-session-attachments', home: '/old/home' },
    50
  )

/** The new computer's chat after an earlier move: rebuilt rows, the long note, then a new turn. */
export async function movedChat(database: Database, replyText = 'It is done.') {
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

export async function shown(journal: SqlAgentSessionJournal) {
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
export const hostOf = (journal: SqlAgentSessionJournal) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repair calls only these three members.
  ({
    conversation: async () => ({ journal }),
    serialize: async (_id: string, run: () => Promise<unknown>) => await run(),
    deps: { store: { getConversation: () => ({ currentFence: 2 }) } }
  }) as unknown as Parameters<typeof repairBotMoveChat>[0]

export const here = (rows: Awaited<ReturnType<typeof recordsOf>>) => [
  ...botMoveRecordsHere(rows, {
    oldHome: '/old/home',
    newHome: '/new/home',
    separator: '/',
    ids: { 'old-chat': 'new-chat', 'old-uid': 'new-uid' },
    numbers: { 7: 3 }
  }),
  botMovedNote('move-1', 'Old', 15)
]
