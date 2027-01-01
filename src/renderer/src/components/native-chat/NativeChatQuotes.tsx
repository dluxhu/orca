import type React from 'react'
import { useCallback } from 'react'
import { NativeChatPullRequestChangeContext } from './tools/pull-requests/NativeChatOpenedPullRequestCard'
import {
  NativeChatQuoteJumpContext,
  type NativeChatQuoteJump
} from './selection-quotes/use-native-chat-quote-jump'

/** Opens the closed turn that hides a message; false when none does. Stable, as the quote jump is. */
export function useExpandFoldedItem(
  foldedTurnOf: (itemId: string) => string | undefined,
  expandTurn: (turnKey: string) => void
): (itemId: string) => boolean {
  return useCallback(
    (itemId) => {
      const turnKey = foldedTurnOf(itemId)
      if (turnKey !== undefined) {
        expandTurn(turnKey)
      }
      return turnKey !== undefined
    },
    [expandTurn, foldedTurnOf]
  )
}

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
