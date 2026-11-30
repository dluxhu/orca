import { useCallback } from 'react'
import { nativeChatFoldedTurnOf } from './native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'

/** Expands the collapsed turn that hides a loaded message; false when no turn hides it. */
export function useNativeChatUnfoldTurnOf(
  slots: readonly NativeChatTranscriptSlot[],
  messages: readonly { id: string }[],
  turnKeys: readonly (string | undefined)[],
  [expandedTurnIds, toggleExpandedTurn]: readonly [ReadonlySet<string>, (turnKey: string) => void]
): (messageId: string) => boolean {
  return useCallback(
    (messageId: string) => {
      // Only a turn that is not expanded is returned, so the toggle expands it.
      const turnKey = nativeChatFoldedTurnOf(slots, messages, turnKeys, expandedTurnIds, messageId)
      if (turnKey !== undefined) {
        toggleExpandedTurn(turnKey)
      }
      return turnKey !== undefined
    },
    [toggleExpandedTurn, expandedTurnIds, messages, slots, turnKeys]
  )
}
