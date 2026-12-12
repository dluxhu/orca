// The label of an `@` list row (fork glue of the mention and chat name search patches), out of
// NativeChatAutocompleteMenus.tsx, so that file stays under max-lines.
import type { ComponentProps } from 'react'
import { NativeChatChatNameOption, NativeChatMentionOption } from '../../NativeChatMentionOption'
import { NativeChatMentionLabel } from './NativeChatMentionLabel'
import { nativeChatMentionSessionOf } from './native-chat-mentions'

type OptionProps = ComponentProps<typeof NativeChatMentionOption>
type ChatProps = ComponentProps<typeof NativeChatChatNameOption>

/** Another chat or terminal, a bot's chat found by its name, or a room member or file. */
export function NativeChatMentionRowLabel({
  value,
  sessions,
  chat,
  member,
  match,
  mentions
}: {
  value: string
  sessions: Parameters<typeof nativeChatMentionSessionOf>[0]
  chat: ChatProps['match'] | undefined
  member: OptionProps['member']
  match: OptionProps['match']
  mentions: ChatProps['mentions']
}) {
  const session = nativeChatMentionSessionOf(sessions, value)
  if (session) {
    return <NativeChatMentionLabel item={session} />
  }
  return chat ? (
    <NativeChatChatNameOption match={chat} mentions={mentions} />
  ) : (
    <NativeChatMentionOption value={value} member={member} match={match} />
  )
}
