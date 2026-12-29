import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { NativeChatSentQuote } from '../selection-quotes/NativeChatSentQuote'
import { remarkNativeChatQuoteLines } from './native-chat-quote-lines'

/** Draws each blockquote as a quote chip. */
export function withNativeChatQuoteChips(base: CommentMarkdownExtension): CommentMarkdownExtension {
  return {
    ...base,
    remarkPlugins: [...base.remarkPlugins, remarkNativeChatQuoteLines],
    sanitizeAttributes: {
      ...base.sanitizeAttributes,
      div: [...(base.sanitizeAttributes.div ?? []), 'dataNativeChatQuoteLine']
    },
    components: { ...base.components, blockquote: NativeChatSentQuote }
  }
}
