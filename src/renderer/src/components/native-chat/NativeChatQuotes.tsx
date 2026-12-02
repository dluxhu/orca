import type React from 'react'
import { NativeChatPullRequestChangeContext } from './tools/pull-requests/NativeChatOpenedPullRequestCard'
import {
  NativeChatQuoteJumpContext,
  type NativeChatQuoteJump
} from './selection-quotes/use-native-chat-quote-jump'

export { useNativeChatExpandedTurns } from './messages/disclosure/use-native-chat-expanded-turns'
export { useNativeChatUnfoldTurnOf as useUnfoldTurnOf } from './conversation/slots/use-native-chat-unfold-turn'

/** The message list's contexts: its latest pull request change, and the quote chips' jump. */
export function NativeChatQuotes({
  pullRequests,
  navigation,
  children
}: {
  pullRequests: { latestChangeKey: string | undefined }
  navigation: { jumpToQuote: NativeChatQuoteJump }
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatPullRequestChangeContext.Provider value={pullRequests.latestChangeKey}>
      <NativeChatQuoteJumpContext.Provider value={navigation.jumpToQuote}>
        {children}
      </NativeChatQuoteJumpContext.Provider>
    </NativeChatPullRequestChangeContext.Provider>
  )
}
