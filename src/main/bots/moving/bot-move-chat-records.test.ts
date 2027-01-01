import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { serializeJournalRow } from '../../native-chat/agent-session-journal/durable-rows/journal-row-encoding'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { parseBotMoveRecordRows, replacementOfRow } from './bot-move-chat-records'
import { readBotMoveChatRecords } from './bot-move-chat-records-runtime'
import {
  CLAUDE,
  here,
  hostOf,
  inTurn,
  movedChat,
  recordsOf,
  reply,
  shown,
  TURN,
  UPLOAD
} from './bot-move-chat-records.test-fixture'
import { repairBotMoveChat } from './bot-move-chat-repair'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-move-records-'))
})
afterEach(async () => {
  await closeTestAgentSessionRecordStores()
  rmSync(root, { recursive: true, force: true })
})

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
