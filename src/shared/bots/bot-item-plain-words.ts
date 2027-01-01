// Apart from bot-item-answer-mentions: the bots database worker reads that file, and the bot schemas behind a
// mention would put it over its size limit.
import { splitAgentReferenceNotes } from '../orchestration/mailbox/orchestration-agent-reference'
import { botMentionLabel, splitBotMentions } from './turns/bot-mention-context'

/** Sent words as plain text on one line of the card: a mention reads `@name`, its note is left out. */
export function botItemPlainWords(sent: string): string {
  const split = splitAgentReferenceNotes(sent)
  // The body frames a mention's name as its note does.
  const words = (split?.mentions ?? []).reduce(
    (text, { label }) => text.replaceAll(`@${label.replace(/[\\"[\]]/g, '\\$&')}`, `@${label}`),
    split?.body ?? sent
  )
  return splitBotMentions(words)
    .map((part) => (typeof part === 'string' ? part : botMentionLabel(part)))
    .join('')
}
