// The words of something the person said in the chat: their prompts, and their comments on items.
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import { NativeChatUserMessageFold } from './NativeChatUserMessageFold'
import { nativeChatQuoteSourceProps } from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import type { SentAgentMention } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'

export function NativeChatUserMessageBody({
  messageId,
  markdown,
  drawnMarkdown,
  agentMentions,
  structuredAttachments = false,
  runtimeContext,
  stagedScope,
  onRefolded,
  quoteChips = false
}: {
  messageId: string
  markdown: string
  /** A Slack message's drawn form; copy and folding keep `markdown`. */
  drawnMarkdown?: string
  /** The agents the message mentions, drawn as chips. */
  agentMentions?: readonly SentAgentMention[]
  structuredAttachments?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  onRefolded?: () => void
  /** A chat message: "Add to chat" quotes show as chips, and a selection can quote it. */
  quoteChips?: boolean
}): React.JSX.Element {
  return (
    <NativeChatUserMessageFold
      messageId={messageId}
      markdown={markdown}
      onRefolded={onRefolded}
      // List numbers hang into the bubble's padding; clipping at the text edge cut them off.
      className="-mx-3.5 px-3.5"
    >
      <NativeChatTextAttachments
        content={drawnMarkdown ?? markdown}
        structured={structuredAttachments}
        runtimeContext={runtimeContext}
        stagedScope={stagedScope}
        renderText={(text) => (
          <NativeChatMarkdown
            rowKey={messageId}
            data-native-chat-find-entry={messageId}
            content={text}
            variant="document"
            quoteChips={quoteChips}
            slackMentions={drawnMarkdown !== undefined}
            agentMentions={agentMentions}
            className="text-sm"
            renderCodeBlock={NativeChatCodeBlock}
            {...(quoteChips ? nativeChatQuoteSourceProps(messageId) : {})}
          />
        )}
      />
    </NativeChatUserMessageFold>
  )
}
