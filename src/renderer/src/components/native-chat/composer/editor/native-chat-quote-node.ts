import { ReactNodeViewRenderer, Node } from '@tiptap/react'
import { NativeChatQuotePill } from './NativeChatQuotePill'
import { nativeChatQuoteLayout } from './native-chat-quote-layout'
import { QUOTE_NODE } from '../../../../store/native-chat/drafts/native-chat-prompt-document-text'

/** A quote "Add to chat" took; `token` is the Markdown blockquote and the blank line after it. */
export const NativeChatQuote = Node.create({
  name: QUOTE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatQuotePill),
  addAttributes: () => ({ token: { default: '' } }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => ['span', { 'data-native-chat-quote': node.attrs.token }],
  addProseMirrorPlugins: () => [nativeChatQuoteLayout]
})
