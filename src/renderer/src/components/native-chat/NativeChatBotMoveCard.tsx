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
import { botMoveSetupKind, type BotMoveCard } from '../../../../shared/bots/bot-move-card'
import type { Bot } from '../../../../shared/bot-types'
import { openBotConnectorsTab, openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import type { BotMoveOwnerActionParams } from '../../../../shared/bots/bot-move-params'
import { botErrorMessage } from '../bots/core/bot-presentation'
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
      {/* The host's words for a move; a channel card draws its setup steps below instead of in text. */}
      <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
        {card.kind === 'move'
          ? card.text
          : [
              t(
                'components.native-chat.botMove.carryBy',
                'Carry {{bot}} by {{channel}}: {{reason}}',
                {
                  bot: card.botName,
                  channel: card.channel,
                  reason: card.reason
                }
              ),
              ...(card.ready.length
                ? [
                    t('components.native-chat.botMove.alsoReady', 'Also ready: {{channels}}.', {
                      channels: card.ready.join(', ')
                    })
                  ]
                : [])
            ].join('\n')}
      </p>
      {card.kind === 'channel' && bot ? <ChannelSetup bot={bot} setup={card.setup} /> : null}
    </NativeChatCardFrame>
  )
}

/** Each channel one step away: a button where Orca connects it, a one-line how-to where only the
 *  owner can, and always the by-hand copy. */
function ChannelSetup({ bot, setup }: { bot: Bot; setup: readonly string[] }): React.JSX.Element {
  const t = useTranslate()
  const howTo = (entry: string): string | null => {
    switch (botMoveSetupKind(entry)) {
      case 'ssh':
        return t(
          'components.native-chat.botMove.howToSsh',
          'SSH: turn on Remote Login (or sshd) on the computer that receives, and add the other computer’s key to it.'
        )
      case 'tailscale':
        return t(
          'components.native-chat.botMove.howToTailscale',
          'Tailscale: turn on file sending (Taildrop) on both computers.'
        )
      case 'folder':
        return t(
          'components.native-chat.botMove.howToFolder',
          'Shared folder: mount the same folder on both computers.'
        )
      case 'google':
      case 'connector':
      case 'other':
        return null
    }
  }
  return (
    <div className="mt-2 space-y-1.5">
      {setup.map((entry) => {
        const kind = botMoveSetupKind(entry)
        return (
          <div key={entry} className="flex min-w-0 items-center justify-between gap-3 text-xs">
            {/* The bot's own words first: they can name a port or a rule the general advice can't. */}
            <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
              {entry}
              {howTo(entry) ? <span className="block">{howTo(entry)}</span> : null}
            </span>
            {kind === 'google' || kind === 'connector' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openBotConnectorsTab(bot, kind === 'google' ? 'google' : undefined)}
              >
                {kind === 'google'
                  ? t('components.native-chat.botMove.connectGoogle', 'Set up Google')
                  : t('components.native-chat.botMove.connectOther', 'Open connectors')}
              </Button>
            ) : null}
          </div>
        )
      })}
      <div className="flex min-w-0 items-center justify-between gap-3 text-xs">
        <span className="min-w-0 text-muted-foreground">
          {t(
            'components.native-chat.botMove.byHand',
            'Or copy the package yourself: Settings › Computer shows where it is and where it goes.'
          )}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => openBotSettings(bot.id, 'computer')}
        >
          {t('components.native-chat.botMove.openComputer', 'Open')}
        </Button>
      </div>
    </div>
  )
}
