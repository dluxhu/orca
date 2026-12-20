import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { shortenSameChatQuotes } from '../../selection-quotes/native-chat-quote-shortening'

// Upstream's reply context, re-exported so the structured send (at its max-lines) has one import for both.
export { withNativeChatReplyContext } from '../reply/native-chat-reply-quote'

/** The chat the composer sends to (its recall source): long quotes of its replies go shortened. */
export type SameChatQuoteSource = { messages: readonly NativeChatMessage[] } | undefined

/** `text` with this chat's long quotes in the short shape; `keep` (a command, a retry) sends it as is. */
export function shortenedQuotes(text: string, source: SameChatQuoteSource, keep = false): string {
  return keep || !source ? text : shortenSameChatQuotes(text, source.messages)
}
