// Repairing a chat an earlier move rebuilt from the agent's transcript: the old computer's records go
// in place of the rebuilt part, only when both are the same chat and it is idle.
import { access, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isAgentSessionContextClear } from '../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { JournalReplacementItem } from '../../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import { serializeJournalRow } from '../../native-chat/agent-session-journal/durable-rows/journal-row-encoding'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from '../../native-chat/agent-session-journal/sql-reader/journal-sql-reader-reply-limit'
import type { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { botMoveBodyAtRest, replacementOfRow } from './bot-move-chat-records'
import {
  botMoveRowAsItWas,
  readBotMoveChatParts,
  readBotMoveChatRecords,
  replaceBotMovePart,
  type BotMoveChatParts
} from './bot-move-chat-records-runtime'

/** Why the chat can't be rewritten now, or null. */
export async function botMoveChatBusy(
  journal: Pick<SqlAgentSessionJournal, 'reads'> & {
    queuedMessages?: { waitingCount: () => number | undefined }
  },
  later: readonly AgentJournalRenderItem[]
): Promise<string | null> {
  if (
    (await journal.reads.runningTurn()) !== null ||
    (await journal.reads.pendingSubmissions()).length > 0 ||
    (journal.queuedMessages?.waitingCount() ?? 0) > 0 ||
    later.some(({ body }) => stillRuns(body))
  ) {
    return 'the chat is working or has something waiting; try again once it is idle'
  }
  // Such a row reads back shortened, and writing it back would lose the rest.
  if (
    later.some(
      ({ body }) =>
        (body.kind === 'tool-call' && cutOnRead(body.output)) ||
        (body.kind === 'diff' && cutOnRead(body.patch))
    )
  ) {
    return 'a tool output since the move is too large to write back'
  }
  return null
}

function stillRuns(body: AgentJournalItemBody): boolean {
  const rested = botMoveBodyAtRest(body)
  if (body.kind !== 'message' || rested.kind !== 'message') {
    // At rest, a status is always a new object: it never runs.
    return body.kind !== 'status' && rested !== body
  }
  return (
    rested.state !== body.state ||
    rested.blocks.some((block, index) => {
      const now = body.blocks[index]
      return (
        ('state' in block ? block.state : undefined) !==
          (now && 'state' in now ? now.state : undefined) ||
        (block.type === 'subagent-group' &&
          now?.type === 'subagent-group' &&
          block.agents.some((agent, at) => agent.state !== now.agents[at]?.state))
      )
    })
  )
}

function cutOnRead(payload: { truncated: boolean; byteLength: number } | undefined): boolean {
  return payload?.truncated === true && payload.byteLength > JOURNAL_READER_REPLY_BYTE_LIMIT / 4
}

const REPLY_COMPARED_CHARS = 400
// Claude's own filler after an interrupted turn, which its transcript holds and Orca never shows.
const FILLER_REPLY = 'No response requested.'

function replies(rows: readonly Pick<AgentJournalRenderItem, 'body' | 'agentId'>[]): string[] {
  return rows.flatMap(({ body, agentId }) => {
    if (body.kind !== 'message' || body.role !== 'assistant' || agentId !== undefined) {
      return []
    }
    const text = body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
    return text === '' || text === FILLER_REPLY ? [] : [text.slice(0, REPLY_COMPARED_CHARS)]
  })
}

/** Why `records` aren't the rebuilt part's own chat, or null: every rebuilt reply must be among the
 *  recorded ones, in order, and both must end with the same one. */
export function botMoveRecordsMismatch(
  rebuilt: readonly AgentJournalRenderItem[],
  records: readonly Pick<AgentJournalRenderItem, 'body' | 'agentId'>[]
): string | null {
  const wanted = replies(rebuilt)
  const recorded = replies(records)
  if (wanted.length === 0) {
    return 'the moved part has no reply to compare'
  }
  let at = -1
  for (const text of wanted) {
    at = recorded.indexOf(text, at + 1)
    if (at === -1) {
      return 'the records don’t match the moved part'
    }
  }
  return wanted.at(-1) === recorded.at(-1) ? null : 'the records end at another reply'
}

const UNREADABLE_BACKUP = 'the saved copy of its earlier history can’t be read'

export type BotMoveRepairMode = 'check' | 'apply' | 'undo'
export type BotMoveRepairResult = {
  sessionId: string
  /** `change`: would change (check) or changed. */
  outcome: 'change' | 'unchanged' | 'refused'
  reason?: string
  /** Rows of the moved part now, and after. */
  from?: number
  to?: number
  /** Rows since the move, kept as they are. */
  kept?: number
}

function sameIds(parts: BotMoveChatParts, items: readonly JournalReplacementItem[]): boolean {
  return (
    parts.moved.length === items.length &&
    items.every((item, index) => agentJournalItemKey(item.identity) === parts.moved[index]!.itemId)
  )
}

/** Swaps an earlier move's rebuilt history for the records, or back from the backup. Anything that
 *  doesn't fit exactly leaves the chat as it is, with the reason. */
export async function repairBotMoveChat(
  host: Pick<StructuredAgentSessionHost, 'conversation' | 'deps' | 'serialize'>,
  sessionId: string,
  input: { mode: BotMoveRepairMode; moved: readonly JournalReplacementItem[]; backup: string }
): Promise<BotMoveRepairResult> {
  const { journal } = await host.conversation(sessionId)
  return await host.serialize(sessionId, async () => {
    const refused = (reason: string): BotMoveRepairResult => ({
      sessionId,
      outcome: 'refused',
      reason
    })
    const parts = await readBotMoveChatParts(journal)
    if (sameIds(parts, input.moved)) {
      return { sessionId, outcome: 'unchanged' }
    }
    const later = new Set(parts.later.map((item) => item.itemId))
    const why =
      (await botMoveChatBusy(journal, parts.later)) ??
      (input.moved.some((item) => later.has(agentJournalItemKey(item.identity)))
        ? 'the chat has some of these records since the move'
        : // Sends keep their old positions, so a clear written after them would hide them from the chat.
          [...input.moved, ...parts.later].some(({ body }) => isAgentSessionContextClear(body))
          ? 'the chat was cleared with /clear'
          : input.mode === 'undo'
            ? null
            : botMoveRecordsMismatch(parts.moved, input.moved))
    if (why) {
      return refused(why)
    }
    const result: BotMoveRepairResult = {
      sessionId,
      outcome: 'change',
      from: parts.moved.length,
      to: input.moved.length,
      kept: parts.later.length
    }
    if (input.mode === 'check') {
      return result
    }
    // The first copy is the original: a second package must not replace it.
    const saved = await exists(input.backup)
    if (input.mode === 'apply' && !saved) {
      await writeFileDurable(
        durableWriteTempPath(input.backup),
        input.backup,
        parts.moved
          .map((item) => `${serializeJournalRow(botMoveRowAsItWas(parts, item))}\n`)
          .join(''),
        0o600
      )
    }
    if (input.mode === 'apply' && (await readBotMoveChatRecords(input.backup)) === null) {
      if (!saved) {
        await rm(input.backup, { force: true })
      }
      return refused(UNREADABLE_BACKUP)
    }
    await replaceBotMovePart(host, sessionId, journal, parts, input.moved)
    return result
  })
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isFileMissing(error)) {
      return false
    }
    throw error
  }
}

/** Puts back what the first repair replaced; null when the chat has no saved copy. */
export async function undoBotMoveChat(
  host: Parameters<typeof repairBotMoveChat>[0],
  sessionId: string,
  backup: string
): Promise<BotMoveRepairResult | null> {
  if (!(await exists(backup))) {
    return null
  }
  const rows = await readBotMoveChatRecords(backup)
  return rows
    ? await repairBotMoveChat(host, sessionId, {
        mode: 'undo',
        moved: rows.map(replacementOfRow),
        backup
      })
    : { sessionId, outcome: 'refused', reason: UNREADABLE_BACKUP }
}

export function botMoveBackupPath(folder: string, sessionId: string): string {
  return join(folder, `${encodeURIComponent(sessionId)}.jsonl`)
}
