// A move's cards: Move (in the bot's chat, from `orca bot move`) and the channel the new bot proposes
// (in its own chat). Each press calls an owner-only method on the bot's host; the card's state is
// read from the bot as it is now.
import { useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useCardBot } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotMoveCard } from '../../../../shared/bots/bot-move-card'
import type { BotMoveOwnerActionParams } from '../../../../shared/bots/bot-move-params'
import { botErrorMessage } from '../bots/bot-presentation'
import {
  NativeChatCardActions,
  NativeChatCardAvatar,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'

export function NativeChatBotMoveCard({ card }: { card: BotMoveCard }): React.JSX.Element {
  const t = useTranslate()
  useTranslation()
  const { bot, ref } = useCardBot(card.botId)
  const [busy, setBusy] = useState(false)
  const press = (params: BotMoveOwnerActionParams) => {
    setBusy(true)
    void callBotRpc(ref, 'bots.move.owner', params)
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const move = bot?.move
  let status: React.JSX.Element | null = null
  let actions: React.JSX.Element | null = null
  if (!bot) {
    status = (
      <NativeChatCardStatus tone="muted">
        {t('components.native-chat.botMove.gone', 'Bot deleted')}
      </NativeChatCardStatus>
    )
  } else if (card.kind === 'move') {
    if (move?.role === 'old') {
      status = (
        <NativeChatCardStatus tone="warning">
          {t('components.native-chat.botMove.moving', 'Moving to {{computer}}', {
            computer: card.toName
          })}
        </NativeChatCardStatus>
      )
      actions = (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => press({ action: 'cancel', botId: bot.id })}
        >
          {t('components.native-chat.botMove.cancel', 'Cancel move')}
        </Button>
      )
    } else if (!move) {
      actions = (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => press({ action: 'start', botId: bot.id, to: card.to })}
        >
          {t('components.native-chat.botMove.move', 'Move to {{computer}}', {
            computer: card.toName
          })}
        </Button>
      )
    }
  } else if (move?.role === 'moving' && move.step === 'channel') {
    actions = (
      <Button
        type="button"
        size="sm"
        disabled={busy}
        onClick={() => press({ action: 'confirm-channel', botId: bot.id, channel: card.channel })}
      >
        {t('components.native-chat.botMove.use', 'Use {{channel}}', { channel: card.channel })}
      </Button>
    )
  } else {
    status = (
      <NativeChatCardStatus tone="success">
        {move?.channel
          ? t('components.native-chat.botMove.confirmed', 'Confirmed: {{channel}}', {
              channel: move.channel
            })
          : t('components.native-chat.botMove.moved', 'Moved')}
      </NativeChatCardStatus>
    )
  }
  return (
    <NativeChatCardFrame
      avatar={
        <NativeChatCardAvatar>
          <ArrowRightLeft className="size-4 text-muted-foreground" aria-hidden />
        </NativeChatCardAvatar>
      }
      heading={
        card.kind === 'move'
          ? t('components.native-chat.botMove.heading', 'Move to another computer')
          : t('components.native-chat.botMove.channelHeading', 'How to carry {{bot}}', {
              bot: card.botName
            })
      }
      status={status}
      footer={actions ? <NativeChatCardActions>{actions}</NativeChatCardActions> : undefined}
    >
      {/* The host's words, which name the computer, the size and what to update after. */}
      <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{card.text}</p>
    </NativeChatCardFrame>
  )
}
