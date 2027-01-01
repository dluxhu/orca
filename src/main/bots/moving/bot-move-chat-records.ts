// A moved chat's own Orca records: the rows its chat shows (messages, turns, tool calls with their
// output, notes), carried beside the agent's transcript and put in place of the history rebuilt from
// it. Only what a chat shows is carried: nothing here can send, ask or run on the new computer.
import { savedRewindKeys } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalLinkageFields } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isSettledBackgroundTaskState } from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { isTerminalSubagentState } from '../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { JournalReplacementItem } from '../../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import {
  parseJournalRow,
  type JournalItemRow
} from '../../native-chat/agent-session-journal/durable-rows/journal-row-schema'
import { journalRowBase } from '../../native-chat/agent-session-journal/writing/journal-row-builders'
import { mapBodyLinks } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-snapshot'
import { BOT_MOVE_ATTACHMENTS_FOLDER } from './bot-move-chat-journal'

/** Larger records stay behind: the chat keeps its rebuilt history. */
// shortcut: a chat's records are held in memory whole, so stream them if chats outgrow this.
export const BOT_MOVE_RECORDS_MAX_BYTES = 64 * 1024 * 1024

// Cards that start something when pressed, by the field they ride on; each keeps its plain line.
const ACTION_CARDS = [
  'botMove',
  'connectorOffer',
  'handoffOffer',
  'botCreateOffer',
  'botCreateOfferWithAgent',
  'botImportPlan',
  'googleSetup',
  'composioSetup'
]
// What ties a message to a delivery, a claim or a goal the old computer still owns.
const LIVE_MESSAGE_FIELDS = [
  'connectorConversation',
  'connectorDelivery',
  'connectorClaim',
  'carriedCards',
  'carriedAskers',
  'leaveEligible'
]

function without<T extends object>(value: T, fields: readonly string[]): T {
  const copy = { ...value }
  for (const field of fields) {
    Reflect.deleteProperty(copy, field)
  }
  return copy
}

/** Every string inside a JSON value, rewritten. */
function mapStrings<T>(value: T, map: (text: string) => string): T {
  const mapped: T = JSON.parse(JSON.stringify(value), (_key, entry: unknown) =>
    typeof entry === 'string' ? map(entry) : entry
  )
  return mapped
}

function messageAtRest(body: AgentJournalMessageItem): AgentJournalMessageItem {
  return {
    ...without(body, LIVE_MESSAGE_FIELDS),
    ...(body.state === 'running' ? { state: 'completed' as const } : {}),
    blocks: body.blocks.map((block) => {
      switch (block.type) {
        case 'tool-call':
          return block.state === 'running'
            ? { ...block, state: 'failed' as const, endedAs: 'interrupted' as const }
            : block
        case 'background-task':
          return isSettledBackgroundTaskState(block.state)
            ? block
            : { ...block, state: 'unverifiable' as const }
        case 'subagent':
          return isTerminalSubagentState(block.state)
            ? block
            : { ...block, state: 'unverifiable' as const }
        case 'subagent-group':
          return {
            ...block,
            agents: block.agents.map((agent) =>
              isTerminalSubagentState(agent.state)
                ? agent
                : { ...agent, state: 'unverifiable' as const }
            )
          }
        case 'text':
          return without(block, ['usageLimitTurnItemId', 'orcaStop', ...ACTION_CARDS])
        case 'tool-result':
        case 'image-ref':
          return block
      }
      return block
    })
  }
}

/** The row as history: what still ran has ended, what still asked is withdrawn, and marks Orca acts
 *  on by itself (a usage limit's or a stop's Continue, a goal) are gone. */
export function botMoveBodyAtRest(body: AgentJournalItemBody): AgentJournalItemBody {
  switch (body.kind) {
    case 'turn':
      return body.state === 'running' ? { ...body, state: 'interrupted' } : body
    case 'tool-call':
      return body.state === 'running' ? { ...body, state: 'failed', endedAs: 'interrupted' } : body
    case 'approval':
    case 'question':
      return body.resolution.state === 'pending'
        ? {
            ...body,
            resolution: { ...body.resolution, state: 'cancelled', cancelCause: 'agentEnded' }
          }
        : body
    case 'message':
      return messageAtRest(body)
    case 'status': {
      const acts = ACTION_CARDS.some((field) => field in body)
      return {
        ...without(body, [
          'threadGoal',
          'forkedFrom',
          'orcaStop',
          ...(body.failure?.kind === 'usageLimitReached' ? ['failure'] : []),
          ...ACTION_CARDS,
          // The presentation alone would still draw the card.
          ...(acts || body.threadGoal || body.forkedFrom || body.orcaStop ? ['presentation'] : [])
        ]),
        ...(body.turnLifecycle?.state === 'running'
          ? { turnLifecycle: { ...body.turnLifecycle, state: 'interrupted' as const } }
          : {})
      }
    }
    case 'diff':
    case 'agent-start':
    case 'agent-handoff':
    case 'automation-saved':
    case 'tool-added':
    case 'wait-ended':
    case 'automation-run-not-started':
    case 'bot-item-note':
      return body
  }
}

/** Uploads are carried into the home, so the records name them there. */
function movedUploads(
  body: AgentJournalItemBody,
  from: string,
  to: { folder: string; separator: string }
): AgentJournalItemBody {
  if (!JSON.stringify(body).includes(JSON.stringify(from).slice(1, -1))) {
    return body
  }
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const upload = new RegExp(`${escaped}[\\\\/]([0-9a-f-]{36})[\\\\/]`, 'g')
  return mapStrings(body, (text) =>
    text.replace(upload, (_match, id: string) =>
      [to.folder, BOT_MOVE_ATTACHMENTS_FOLDER, id, ''].join(to.separator)
    )
  )
}

export function inJournalOrder(items: readonly AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return [...items].sort(
    (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0)
  )
}

/** The chat's rows as the package carries them, in the chat's order. A sent message takes the id its
 *  agent gave it, since the send itself stays behind; one never sent is left out. */
export function botMoveRecordRows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  paths: { uploadRoot: string; home: string; separator: string }
): JournalItemRow[] {
  const keys = savedRewindKeys(submissions)
  const accepted = new Set(
    submissions
      .filter((send) => send.dispatchState === 'accepted' && send.providerItemId)
      .map((send) => agentJournalSubmissionKey(send.clientMessageId))
  )
  const kept = inJournalOrder(items).filter((item) => !keys.omitted.has(item.itemId))
  const taken = new Set(kept.map((item) => item.itemId))
  const ids = new Map<string, string>()
  for (const { itemId } of kept) {
    if (!keys.hasSubmission(itemId)) {
      continue
    }
    const agentsOwn = accepted.has(itemId) ? keys.providerKey(itemId) : null
    // Two sends the agent took as one, or a send it never named: still history, under a plain id.
    const next =
      agentsOwn !== null && !taken.has(agentsOwn)
        ? agentsOwn
        : agentJournalItemKey({
            provider: 'legacy',
            agent: 'claude',
            sessionId: 'moved-send',
            recordId: itemId
          })
    taken.add(next)
    ids.set(itemId, next)
  }
  const link = (id: string) => ids.get(id) ?? id
  return kept.map((item, index) => {
    const body = movedUploads(mapBodyLinks(botMoveBodyAtRest(item.body), link), paths.uploadRoot, {
      folder: paths.home,
      separator: paths.separator
    })
    return {
      kind: 'item',
      itemId: link(item.itemId),
      revision: 1,
      body,
      ...journalRowBase('moved', index + 1, 0, item.observedAt, [body]),
      ownerFence: 0,
      ...(item.turnScope
        ? {
            turnScope:
              item.turnScope.kind === 'turn'
                ? { kind: 'turn', turnItemId: link(item.turnScope.turnItemId) }
                : item.turnScope
          }
        : {}),
      ...agentJournalLinkageFields(item)
    }
  })
}

/** The rows of a records file; null when any line is broken or from a newer Orca, so a chat never
 *  shows half of its records. */
export function parseBotMoveRecordRows(text: string): JournalItemRow[] | null {
  const rows: JournalItemRow[] = []
  const ids = new Set<string>()
  for (const line of text.split('\n')) {
    if (line === '') {
      continue
    }
    const parsed = parseJournalRow(line)
    if (
      !parsed.ok ||
      parsed.row.kind !== 'item' ||
      ids.has(parsed.row.itemId) ||
      !parseAgentJournalItemKey(parsed.row.itemId)
    ) {
      return null
    }
    ids.add(parsed.row.itemId)
    rows.push(parsed.row)
  }
  return rows.length > 0 ? rows : null
}

export function replacementOfRow(row: JournalItemRow): JournalReplacementItem {
  const identity = parseAgentJournalItemKey(row.itemId)
  if (!identity) {
    throw new Error('bot-move-record-identity')
  }
  return {
    identity,
    body: row.body,
    observedAt: row.ts,
    ownerFence: row.ownerFence ?? 0,
    ...(row.executionOwner === undefined ? {} : { executionOwner: row.executionOwner }),
    ...(row.turnScope ? { turnScope: row.turnScope } : {}),
    ...agentJournalLinkageFields(row)
  }
}

export type BotMoveRecordTarget = {
  oldHome: string
  newHome: string
  separator: string
  /** Old bot, chat and item ids to the new ones, where the move knows them. */
  ids: Readonly<Record<string, string>>
  /** Old item numbers to the new ones. */
  numbers: Readonly<Record<number, number>>
}

/** Carried rows as the new computer's own: their notes name the new bot, chats and items. */
export function botMoveRecordsHere(
  rows: readonly JournalItemRow[],
  target: BotMoveRecordTarget
): JournalReplacementItem[] {
  const oldUploads = `${target.oldHome}${target.oldHome.includes('\\') ? '\\' : '/'}${BOT_MOVE_ATTACHMENTS_FOLDER}`
  const named = (text: string) => (Object.hasOwn(target.ids, text) ? target.ids[text]! : text)
  return rows.map((row) => {
    // Rested again: the file came from another computer, whatever build packed it.
    let body = botMoveBodyAtRest(row.body)
    if (body.kind === 'bot-item-note') {
      body = {
        ...body,
        entries: body.entries.map((entry) => ({
          ...entry,
          number: target.numbers[entry.number] ?? entry.number
        }))
      }
    }
    if (body.kind !== 'message' && body.kind !== 'tool-call' && body.kind !== 'diff') {
      body = mapStrings(body, named)
    }
    body = movedUploads(body, oldUploads, { folder: target.newHome, separator: target.separator })
    return { ...replacementOfRow({ ...row, body }), ownerFence: 0 }
  })
}
