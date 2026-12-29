import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import { claudeMessageBody, type claudeMessageIdentity } from './claude-structured-item-translation'

/** Writes the row of a prompt sent through Remote Control: no host submission row shows it. */
export function journalClaudeRemotePrompt(
  ctx: Pick<ClaudeMessageJournalContext, 'sink' | 'turn'>,
  identity: ReturnType<typeof claudeMessageIdentity>,
  envelope: Parameters<typeof claudeMessageBody>[0],
  startsTurn: boolean
): boolean {
  const body = claudeMessageBody(envelope)
  if (!body) {
    return false
  }
  // An opener sits outside turns like a host submission; a folded prompt joins the running turn.
  ctx.sink.appendItem(identity, body, {
    turnScope: startsTurn ? AGENT_JOURNAL_THREAD_SCOPE : ctx.turn.turnScope,
    lifecycle: true
  })
  return true
}
