// The `@` list's bot chats found by name and the query rule for their names, out of native-chat-composer-room.ts (fork glue of the
// mention and chat name search patches), so that file stays under max-lines.
import { useContext, useEffect, useMemo } from 'react'
import type { NativeChatBotChatPicker } from '../../native-chat-mention-chats'
import type { NativeChatComposerRoom } from '../native-chat-composer-types'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext
} from '../../native-chat-room-context'
import {
  nativeChatChatNameMatches,
  nativeChatMentionKeepsQuery,
  nativeChatTypesMention
} from './native-chat-mention-chat-search'

/** A query also finds a bot's chat by its name, listed after the bots. Chat names are read while an
 *  `@` word is typed, so its spaced query can match one once they load. */
export function useNativeChatMentionChatMatches(
  picker: NativeChatBotChatPicker | undefined,
  drillOpen: boolean,
  query: string | null,
  draft: string,
  caret: number
) {
  const searchChats = picker?.search
  const chatQuery = !drillOpen && query?.trim() ? query : null
  const findsChats = !drillOpen && (query !== null || nativeChatTypesMention(draft, caret))
  useEffect(() => {
    if (!searchChats || !findsChats) {
      return
    }
    searchChats(true)
    return () => searchChats(false)
  }, [searchChats, findsChats])
  const namedChats = picker?.named
  return useMemo(
    () =>
      chatQuery !== null && namedChats ? nativeChatChatNameMatches(namedChats, chatQuery) : [],
    [chatQuery, namedChats]
  )
}

/** While a pickable member's name, or a bot's chat name, matches, an `@` query may hold spaces
 *  (`@eng n`, `@routine j`). */
export function useNativeChatMentionNameMatches(
  ownRoom: NativeChatComposerRoom | undefined
): ((query: string) => boolean) | undefined {
  const botChatRoom = useContext(NativeChatBotChatRoomContext)
  const chatPicker = useContext(NativeChatBotChatPickerContext)
  const mentions = (ownRoom ?? botChatRoom)?.mentions
  // A group room lists no chats by name.
  const named = ownRoom ? undefined : chatPicker?.named
  return useMemo(
    () =>
      mentions
        ? (query: string) => nativeChatMentionKeepsQuery(mentions, named ?? [], query)
        : undefined,
    [mentions, named]
  )
}
