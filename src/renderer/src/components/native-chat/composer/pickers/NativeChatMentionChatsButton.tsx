import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** The mouse way into a bot's chats, over the end of its row; the keyboard way is the right arrow. */
export function NativeChatMentionChatsButton({
  selected,
  onEnter
}: {
  selected: boolean
  onEnter: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      onPointerDown={(event) => event.preventDefault()}
      onClick={onEnter}
      className={cn(
        'absolute top-1/2 right-2 h-6 -translate-y-1/2 items-center gap-0.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-background/60 hover:text-foreground',
        selected ? 'flex' : 'hidden group-hover/bot-row:flex'
      )}
    >
      {t('components.native-chat.composer.botChats', 'Chats')}
      <ChevronRight aria-hidden className="size-3" />
    </button>
  )
}
