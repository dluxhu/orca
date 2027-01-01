import { useContext, useEffect, useMemo } from 'react'
import type { NativeChatBotChatPicker } from '../../native-chat-mention-chats'
import type { NativeChatComposerRoom } from '../native-chat-composer-types'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext
} from '../../native-chat-room-context'
import {
  nativeChatChatNameMatches,
  nativeChatMentionKeepsQuery
} from './native-chat-mention-chat-search'

/** The bot chats an `@` query names. Chat names are read while an `@` word is typed, so its spaced
 *  query can match one once they load. */
export function useNativeChatChatNameMatches({
  picker,
  query,
  typing
}: {
  picker: NativeChatBotChatPicker | null | undefined
  query: string | null
  typing: boolean
}) {
  const search = picker?.search
  const finds = typing || query !== null
  useEffect(() => {
    if (!search || !finds) {
      return
    }
    search(true)
    return () => search(false)
  }, [search, finds])
  const named = picker?.named
  return useMemo(
    () => (query?.trim() && named ? nativeChatChatNameMatches(named, query) : []),
    [query, named]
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
  const group = !!ownRoom?.replies
  // A group room lists no chats by name.
  const named = ownRoom ? undefined : chatPicker?.named
  return useMemo(
    () =>
      mentions
        ? (query: string) =>
            !(group && query.includes('\t')) &&
            nativeChatMentionKeepsQuery(mentions, named ?? [], query)
        : undefined,
    [group, mentions, named]
  )
}
