// Repairing a chat that went on after its move: what must survive, and what must be refused.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  claude,
  here,
  hostOf,
  movedChat,
  orca,
  recordsOf,
  reply,
  shown
} from './bot-move-chat-records.test-fixture'
import { repairBotMoveChat, undoBotMoveChat } from './bot-move-chat-repair'
import { pairBotMoveChats } from './bot-move-history'

let root: string
let backup: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-move-repair-'))
  backup = join(root, 'backup.jsonl')
})
afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  rmSync(root, { recursive: true, force: true })
})

async function chats() {
  const database = await openTestAgentSessionDatabase(root)
  return { moved: here(await recordsOf(database)), journal: await movedChat(database) }
}

type Moved = Awaited<ReturnType<typeof chats>>['moved']
const apply = (journal: SqlAgentSessionJournal, moved: Moved) =>
  repairBotMoveChat(hostOf(journal), 'new-chat', { mode: 'apply', moved, backup })
const undo = (journal: SqlAgentSessionJournal) =>
  undoBotMoveChat(hostOf(journal), 'new-chat', backup)

const prompt = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
const send = (journal: SqlAgentSessionJournal, id: string) =>
  journal.appendSubmission({
    clientMessageId: id,
    fence: 2,
    origin: 'client',
    body: prompt(id),
    payloadFingerprint: agentSessionSendBodyFingerprint('new-chat', prompt(id))
  })
const answer = (journal: SqlAgentSessionJournal, uuid: string, at: number) =>
  journal.appendItem(claude(uuid), reply(uuid), {
    fence: 2,
    observedAt: at,
    turnScope: { kind: 'thread' }
  })

it('keeps a real send and entries from after the repair, through the repair and its undo', async () => {
  const { journal, moved } = await chats()
  const rebuilt = await shown(journal)
  await send(journal, 'send-1')
  await journal.resolveDispatch({
    clientMessageId: 'send-1',
    fence: 2,
    state: 'accepted',
    providerIdentity: claude('sent-1')
  })
  await answer(journal, 'block:m10:0', 300)
  const sent = await journal.reads.submission('send-1')
  expect(sent).toMatchObject({ dispatchState: 'accepted' })
  const since = (await shown(journal)).slice(3)
  expect(since).toHaveLength(4)

  expect(await apply(journal, moved)).toMatchObject({ outcome: 'change', kept: 4 })
  expect((await shown(journal)).slice(7)).toEqual(since)
  expect(await journal.reads.submission('send-1')).toEqual(sent)
  expect(await journal.reads.pendingSubmissions()).toEqual([])

  // The agent naming the send again finds its row; a new answer goes last.
  await journal.appendItem(claude('sent-1'), prompt('send-1'), {
    fence: 2,
    turnScope: { kind: 'thread' }
  })
  await answer(journal, 'block:m11:0', 400)
  const later = (await shown(journal)).slice(7)
  expect(later.map(({ id }) => id)).toEqual([
    ...since.map(({ id }) => id),
    'claude:conversation-1:block%3Am11%3A0'
  ])

  expect(await undo(journal)).toMatchObject({ outcome: 'change', from: 7, to: 3, kept: 5 })
  expect(await shown(journal)).toEqual([...rebuilt.slice(0, 3), ...later])
})

it('keeps the first saved copy when another package is applied, so undo reaches the original', async () => {
  const { journal, moved } = await chats()
  const rebuilt = await shown(journal)
  await apply(journal, moved)
  const first = readFileSync(backup, 'utf8')
  const other = moved.filter(({ body }) => body.kind !== 'bot-item-note')
  expect(await apply(journal, other)).toMatchObject({ outcome: 'change', from: 7, to: 6 })
  expect(readFileSync(backup, 'utf8')).toBe(first)
  expect(await undo(journal)).toMatchObject({ outcome: 'change', to: 3 })
  expect(await shown(journal)).toEqual(rebuilt)
})

it('changes nothing when the saved copy can’t be read, and tells that from having none', async () => {
  const { journal, moved } = await chats()
  const before = await shown(journal)
  expect(await undo(journal)).toBeNull()
  writeFileSync(backup, '{"kind":"item"')
  const refused = {
    sessionId: 'new-chat',
    outcome: 'refused',
    reason: 'the saved copy of its earlier history can’t be read'
  }
  expect(await apply(journal, moved)).toEqual(refused)
  expect(await undo(journal)).toEqual(refused)
  expect(await shown(journal)).toEqual(before)
  expect(readFileSync(backup, 'utf8')).toBe('{"kind":"item"')
})

it.each([
  ['a pending send', (journal: SqlAgentSessionJournal) => send(journal, 'send-1')],
  [
    'a queued message',
    (journal: SqlAgentSessionJournal) =>
      journal.queuedMessages.insert({ messageId: 'queued-1', body: prompt('queued-1') })
  ]
])('refuses a chat with %s', async (_what, leave) => {
  const { journal, moved } = await chats()
  await leave(journal)
  const before = await shown(journal)
  expect(await apply(journal, moved)).toMatchObject({
    outcome: 'refused',
    reason: 'the chat is working or has something waiting; try again once it is idle'
  })
  expect(await shown(journal)).toEqual(before)
})

it('refuses a chat with a /clear since the move, or in the old records', async () => {
  const { journal, moved } = await chats()
  const boundary = { operationId: 'clear-1', afterFence: 2, clearedAt: 250 }
  const refused = { outcome: 'refused', reason: 'the chat was cleared with /clear' }
  const before = await shown(journal)
  const cleared = {
    identity: orca('context-clear:old'),
    body: { kind: 'status' as const, text: 'Context cleared', contextClear: boundary },
    ownerFence: 0
  }
  expect(await apply(journal, [cleared, ...moved])).toMatchObject(refused)
  expect(await shown(journal)).toEqual(before)
  await journal.write({ kind: 'context-clear', boundary })
  const after = await shown(journal)
  expect(await apply(journal, moved)).toMatchObject(refused)
  expect(await shown(journal)).toEqual(after)
})

it('pairs no chat whose Claude conversation another chat is on too', () => {
  const chat = (sessionId: string, ...ids: string[]) => ({
    sessionId,
    providerHandleChain: ids.map((nativeId) => ({ handle: { nativeId } }))
  })
  const packed = ['one', 'two', 'three', 'four', 'gone'].map((providerSessionId) => ({
    providerSessionId
  }))
  const here = [chat('a', 'one'), chat('b', 'two'), chat('c', 'two'), chat('d', 'three', 'four')]
  expect(
    pairBotMoveChats(packed, here).map(({ sessionId, shared }) => [sessionId, shared])
  ).toEqual([
    ['a', false],
    ['b', true],
    ['c', true],
    ['d', true],
    ['d', true]
  ])
})
