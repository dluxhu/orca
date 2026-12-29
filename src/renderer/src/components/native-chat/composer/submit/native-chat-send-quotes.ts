import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { shortenSameChatQuotes } from '../../selection-quotes/native-chat-quote-shortening'

/** The chat the composer sends to (its recall source): long quotes of its replies go shortened. */
export type SameChatQuoteSource = { messages: readonly NativeChatMessage[] } | undefined

/** `text` with this chat's long quotes in the short shape; `keep` (a command, a retry) sends it as is. */
export function shortenedQuotes(text: string, source: SameChatQuoteSource, keep = false): string {
  return keep || !source ? text : shortenSameChatQuotes(text, source.messages)
}
