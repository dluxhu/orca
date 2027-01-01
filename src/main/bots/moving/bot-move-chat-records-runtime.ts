// A moved chat's records on each side: read from the old chat's journal into the package, and put in
// place of the history the new computer rebuilt from the agent's transcript, in one journal write.
// What the chat got since the move is written back with it, unchanged and in the same order.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { sep } from 'node:path'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalLinkageFields } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { JournalReplacementItem } from '../../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import type { JournalItemRow } from '../../native-chat/agent-session-journal/durable-rows/journal-row-schema'
import { serializeJournalRow } from '../../native-chat/agent-session-journal/durable-rows/journal-row-encoding'
import type { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import { journalRowBase } from '../../native-chat/agent-session-journal/writing/journal-row-builders'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import {
  BOT_MOVE_RECORDS_MAX_BYTES,
  botMoveRecordRows,
  inJournalOrder,
  parseBotMoveRecordRows,
  replacementOfRow
} from './bot-move-chat-records'

type Journal = Pick<SqlAgentSessionJournal, 'reads' | 'write' | 'physicalCursor'>

const EVERY_KIND: Record<AgentJournalItemBody['kind'], true> = {
  message: true,
  'tool-call': true,
  diff: true,
  approval: true,
  question: true,
  status: true,
  turn: true,
  'agent-start': true,
  'agent-handoff': true,
  'automation-saved': true,
  'tool-added': true,
  'wait-ended': true,
  'automation-run-not-started': true,
  'bot-item-note': true
}
const isBodyKind = (kind: string): kind is AgentJournalItemBody['kind'] => kind in EVERY_KIND
const KINDS = Object.keys(EVERY_KIND).filter(isBodyKind)

export function botMoveChatRecordsPath(sessionId: string): string {
  return `chat/${sessionId}/records.jsonl`
}

async function readItems(journal: Pick<Journal, 'reads'>): Promise<AgentJournalRenderItem[]> {
  const items: AgentJournalRenderItem[] = []
  await journal.reads.visitItems({ kinds: KINDS }, (_id, _sequence, _body, _by, item) => {
    items.push(item)
  })
  return inJournalOrder(items)
}

/** The chat's rows for the package, up to `before` when given: an old bot still answers questions
 *  after it packed, and those answers stay with it. */
export async function readBotMoveRecordRows(
  journal: Pick<Journal, 'reads'>,
  paths: { uploadRoot: string; home: string },
  before = Number.POSITIVE_INFINITY
): Promise<JournalItemRow[]> {
  const items = await readItems(journal)
  const later = items.findIndex((item) => item.observedAt > before)
  const kept = later === -1 ? items : items.slice(0, later)
  const submissions: AgentJournalSubmission[] = []
  for (const item of kept) {
    const identity = parseAgentJournalItemKey(item.itemId)
    if (identity?.provider === 'orca' && item.body.kind === 'message') {
      const sent = await journal.reads.submission(identity.clientMessageId)
      if (sent) {
        submissions.push(sent)
      }
    }
  }
  return botMoveRecordRows(kept, submissions, { ...paths, separator: sep })
}

/** Writes the chat's records file; false when the chat has none it can carry, and the new computer
 *  rebuilds its history from the transcript. */
export async function writeBotMoveChatRecords(
  host: Pick<StructuredAgentSessionHost, 'conversation'>,
  sessionId: string,
  input: { home: string; path: string; before?: number }
): Promise<boolean> {
  try {
    const { journal } = await host.conversation(sessionId)
    const rows = await readBotMoveRecordRows(
      journal,
      { uploadRoot: agentSessionAttachmentStoreRoot(getProfileUserDataPath()), home: input.home },
      input.before
    )
    const text = rows.map((row) => `${serializeJournalRow(row)}\n`).join('')
    // Read back as the new computer will: a row it would refuse is found out here.
    if (
      Buffer.byteLength(text) > BOT_MOVE_RECORDS_MAX_BYTES ||
      parseBotMoveRecordRows(text) === null
    ) {
      console.warn('[bots] a moved chat’s records can’t be carried:', sessionId)
      return false
    }
    await writeFile(input.path, text, { mode: 0o600 })
    return true
  } catch (error) {
    console.warn('[bots] a moved chat’s records couldn’t be read:', error)
    return false
  }
}

/** The records in an opened package; null when it has none, or none this Orca can read whole. */
export async function readBotMoveChatRecords(path: string): Promise<JournalItemRow[] | null> {
  const size = await stat(path).then(
    (info) => info.size,
    (error: unknown) => {
      if (isFileMissing(error)) {
        return null
      }
      throw error
    }
  )
  return size === null || size > BOT_MOVE_RECORDS_MAX_BYTES
    ? null
    : parseBotMoveRecordRows(await readFile(path, 'utf8'))
}

const NOTE_KEY = agentJournalSubmissionKey('bot-move:')

function isMovedNote(item: AgentJournalRenderItem): boolean {
  return (
    item.itemId.startsWith(NOTE_KEY) &&
    item.body.kind === 'status' &&
    item.body.text.startsWith('Moved from ')
  )
}

/** All the new chat says about its move once its records are in place. */
export function botMovedNote(moveId: string, source: string, at: number): JournalReplacementItem {
  return {
    identity: { provider: 'orca', clientMessageId: `bot-move:${moveId}` },
    body: { kind: 'status', text: `Moved from ${source}.` },
    observedAt: at,
    turnScope: { kind: 'thread' },
    ownerFence: 0
  }
}

/** The chat's rows now: what the move laid (rebuilt or carried), and what came after it. */
export type BotMoveChatParts = {
  moved: AgentJournalRenderItem[]
  later: AgentJournalRenderItem[]
  /** The owner of each row, by its id. */
  owners: Map<string, { ownerFence?: number; executionOwner?: number }>
  sequence: number
}

export async function readBotMoveChatParts(
  journal: Pick<Journal, 'reads' | 'physicalCursor'>
): Promise<BotMoveChatParts> {
  // Taken first: a write after it makes the replacement refuse.
  const { sequence } = journal.physicalCursor()
  const items = await readItems(journal)
  const owners: BotMoveChatParts['owners'] = new Map()
  for (const { itemId } of items) {
    const { ownerFence, executionOwner } = await journal.reads.itemProvenance(itemId)
    owners.set(itemId, { ownerFence, executionOwner })
  }
  // Imported history has no agent run of this computer behind it (fence 0); everything later has.
  const first = items.findIndex(
    (item) => owners.get(item.itemId)?.ownerFence !== 0 && !isMovedNote(item)
  )
  const end = first === -1 ? items.length : first
  return { moved: items.slice(0, end), later: items.slice(end), owners, sequence }
}

/** The row as the chat holds it, to write back unchanged. */
export function botMoveRowAsItWas(
  parts: BotMoveChatParts,
  item: AgentJournalRenderItem
): JournalItemRow {
  const { ownerFence = 0, executionOwner } = parts.owners.get(item.itemId) ?? {}
  return {
    kind: 'item',
    itemId: item.itemId,
    revision: item.revision,
    body: item.body,
    ...journalRowBase('moved', item.sequence, ownerFence, item.observedAt, [item.body]),
    ownerFence,
    ...(executionOwner === undefined ? {} : { executionOwner }),
    ...(item.turnScope ? { turnScope: item.turnScope } : {}),
    ...agentJournalLinkageFields(item)
  }
}

/** Puts `moved` in place of the chat's moved part, in one write; refused if anything was written
 *  since `parts` was read. */
export async function replaceBotMovePart(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string,
  journal: Pick<Journal, 'write'>,
  parts: BotMoveChatParts,
  moved: readonly JournalReplacementItem[]
): Promise<void> {
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
    items: [
      ...moved,
      ...parts.later.map((item) => replacementOfRow(botMoveRowAsItWas(parts, item)))
    ],
    expectedSequence: parts.sequence
  })
}

/** Lays the carried records in a chat the move just adopted. */
export async function layBotMoveChatRecords(
  host: Pick<StructuredAgentSessionHost, 'conversation' | 'deps'>,
  sessionId: string,
  moved: readonly JournalReplacementItem[]
): Promise<void> {
  const { journal } = await host.conversation(sessionId)
  await replaceBotMovePart(host, sessionId, journal, await readBotMoveChatParts(journal), moved)
}
