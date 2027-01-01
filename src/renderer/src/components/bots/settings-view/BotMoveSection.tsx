// Move to another computer, on the bot's Computer page: pick a paired computer, see what goes and
// what to update after, and press Move; during a move, where it stands, with Pack, Unpack and
// Cancel for a package the owner carries by hand. Every press is an owner-only call on the bot's host.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, Copy, FolderOpen, ListChecks } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotMoveOwnerActionParams } from '../../../../../shared/bots/bot-move-params'
import {
  botMoveProgress,
  type BotMovePreview,
  type BotMoveServer,
  type BotMoveStatus
} from '../../../../../shared/bots/bot-move-view'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

type Moving = Extract<BotMoveStatus, { moving: true }>

function useMoveStatus(bot: Bot): BotMoveStatus | null {
  const [status, setStatus] = useState<BotMoveStatus | null>(null)
  // Read again whenever the bot's move changes on its host.
  const moveKey = JSON.stringify(bot.move ?? null)
  useEffect(() => {
    let live = true
    void callBotRpc<'bots.move.read', BotMoveStatus>({ hostId: bot.hostId }, 'bots.move.read', {
      what: 'status',
      botId: bot.id
    })
      .then((next) => live && setStatus(next))
      .catch(() => live && setStatus(null))
    return () => {
      live = false
    }
  }, [bot.hostId, bot.id, moveKey])
  return status
}

/** One owner press on the bot's host; a refusal shows as a toast. */
function pressMove(hostId: Bot['hostId'], params: BotMoveOwnerActionParams): Promise<void> {
  return callBotRpc({ hostId }, 'bots.move.owner', params).then(
    () => undefined,
    (error: unknown) => {
      toast.error(botErrorMessage(error))
    }
  )
}

export function BotMoveSection({ bot }: { bot: Bot }): React.JSX.Element | null {
  const status = useMoveStatus(bot)
  const [busy, setBusy] = useState(false)
  const press = useCallback(
    (params: BotMoveOwnerActionParams): Promise<void> => {
      setBusy(true)
      return pressMove(bot.hostId, params).then(() => setBusy(false))
    },
    [bot.hostId]
  )
  if (!status) {
    return null
  }
  return status.moving ? (
    <MoveUnderWay bot={bot} status={status} busy={busy} press={press} />
  ) : (
    <StartMove bot={bot} busy={busy} press={press} />
  )
}

function StartMove({
  bot,
  busy,
  press
}: {
  bot: Bot
  busy: boolean
  press: (params: BotMoveOwnerActionParams) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [servers, setServers] = useState<BotMoveServer[] | null>(null)
  const [to, setTo] = useState<string | null>(null)
  const [preview, setPreview] = useState<BotMovePreview | null>(null)
  useEffect(() => {
    void callBotRpc<'bots.move.read', { servers: BotMoveServer[] }>(
      { hostId: bot.hostId },
      'bots.move.read',
      {
        what: 'servers'
      }
    )
      .then((answer) => setServers(answer.servers))
      .catch(() => setServers([]))
  }, [bot.hostId])
  // The computer last asked about: a slower answer for one picked before is dropped.
  const asked = useRef<string | null>(null)
  const choose = (next: string): void => {
    asked.current = next
    setTo(next)
    setPreview(null)
    void callBotRpc<'bots.move.read', BotMovePreview>({ hostId: bot.hostId }, 'bots.move.read', {
      what: 'preview',
      botId: bot.id,
      to: next
    })
      .then((answer) => {
        if (asked.current === next) {
          setPreview(answer)
        }
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const target = servers?.find((server) => server.to === to)
  return (
    <SettingsInsetGroup
      title={t('bots.move.title', 'Move to another computer')}
      foot={t(
        'bots.move.foot',
        'The bot is made again on that computer with its soul, memory, skills, items and chats. This one stays as “{{name}} (old)” to answer its questions.',
        { name: bot.name }
      )}
    >
      {servers?.length === 0 ? (
        <SettingsInsetRow
          icon={<ArrowRightLeft />}
          title={t('bots.move.noServers', 'No paired computer')}
          detail={t(
            'bots.move.noServersDetail',
            'Pair another Orca with this one to move the bot there.'
          )}
          wrapDetail
        />
      ) : (
        <SettingsInsetRow
          icon={<ArrowRightLeft />}
          title={t('bots.move.to', 'Move to')}
          end={
            <Select value={to ?? undefined} onValueChange={choose}>
              <SelectTrigger size="xs" aria-label={t('bots.move.pick', 'Pick a computer')}>
                <SelectValue placeholder={t('bots.move.pick', 'Pick a computer')} />
              </SelectTrigger>
              <SelectContent>
                {(servers ?? []).map((server) => (
                  <SelectItem key={server.to} value={server.to}>
                    {server.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      )}
      {preview && to ? (
        <SettingsInsetRow
          icon={<ListChecks />}
          title={
            preview.blockers.length > 0
              ? t('bots.move.notYet', 'Not yet')
              : t('bots.move.ready', 'Ready to move')
          }
          detail={
            <span className="whitespace-pre-wrap">
              {preview.blockers.length > 0 ? preview.blockers.join(' ') : preview.text}
            </span>
          }
          wrapDetail
          wrapEnd="button"
          end={
            preview.blockers.length > 0 ? (
              <Button type="button" variant="outline" size="sm" onClick={() => choose(to)}>
                {t('bots.move.checkAgain', 'Check again')}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void press({ action: 'start', botId: bot.id, to })}
              >
                {t('bots.move.move', 'Move to {{computer}}', { computer: target?.name ?? to })}
              </Button>
            )
          }
        />
      ) : null}
    </SettingsInsetGroup>
  )
}

function MoveUnderWay({
  bot,
  status,
  busy,
  press
}: {
  bot: Bot
  status: Moving
  busy: boolean
  press: (params: BotMoveOwnerActionParams) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const progress = botMoveProgress(status)
  const step = status.role === 'moving' ? status.step : status.peerStep
  // The new bot runs: this one stays for questions until its owner deletes or keeps it.
  const moved = status.role === 'old' && step === 'done'
  const stepLine = moved
    ? t(
        'bots.move.stepDone',
        '{{bot}} runs on {{computer}} now; this one only answers its questions.',
        {
          bot: status.peerBot,
          computer: status.peer
        }
      )
    : progress.done === 1
      ? t('bots.move.stepChannel', 'The two bots are choosing how to carry the package.')
      : progress.done === 2
        ? t('bots.move.stepCarry', 'Channel confirmed: {{channel}}. Next the old bot packs.', {
            channel: status.channel ?? step ?? ''
          })
        : t(
            'bots.move.stepPackage',
            'The package is on its way; the new bot unpacks it on arrival.'
          )
  const copyFolder = (): void => {
    void window.api.ui.writeClipboardText(status.folder)
    toast.success(t('auto.components.skills.SkillRow.pathCopied', 'Path copied'))
  }
  return (
    <SettingsInsetGroup
      title={
        status.role === 'old'
          ? t('bots.move.movingTo', 'Moving to {{computer}}', { computer: status.peer })
          : t('bots.move.movingFrom', 'Moving here from {{computer}}', { computer: status.peer })
      }
      foot={t(
        'bots.move.underWayFoot',
        'To carry the package yourself, copy it from the old computer’s package folder to the new computer’s, then press Unpack there.'
      )}
    >
      <SettingsInsetRow
        icon={<ArrowRightLeft />}
        title={
          moved
            ? t('bots.move.moved', 'Moved')
            : t('bots.move.progress', 'Step {{done}} of {{of}}', progress)
        }
        detail={stepLine}
        wrapDetail
      />
      <SettingsInsetRow
        icon={<FolderOpen />}
        title={
          status.role === 'old'
            ? t('bots.move.outbox', 'Package folder')
            : t('bots.move.inbox', 'Put the package in')
        }
        detail={status.folder}
        wrapDetail
        end={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('bots.settingsView.copyPath', 'Copy path')}
            onClick={copyFolder}
          >
            <Copy />
          </Button>
        }
      />
      <SettingsInsetRow
        title={t('bots.move.actions', 'Your hand on the move')}
        detail={
          status.role === 'old'
            ? t('bots.move.oldActions', '{{bot}} on {{computer}} is the new bot.', {
                bot: status.peerBot,
                computer: status.peer
              })
            : t('bots.move.newActions', '{{bot}} on {{computer}} answers questions.', {
                bot: status.peerBot,
                computer: status.peer
              })
        }
        wrapEnd="button"
        end={
          <span className="flex gap-2">
            {status.role === 'old' && step === 'carry' && !status.packed ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void press({ action: 'pack', botId: bot.id })}
              >
                {t('bots.move.pack', 'Pack')}
              </Button>
            ) : null}
            {status.role === 'moving' && status.step === 'package' ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void press({ action: 'unpack', botId: bot.id })}
              >
                {t('bots.move.unpack', 'Unpack')}
              </Button>
            ) : null}
            {moved && status.kept ? (
              <span className="text-xs text-muted-foreground">{t('bots.move.kept', 'Kept')}</span>
            ) : moved ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void press({ action: 'keep-old', botId: bot.id })}
              >
                {t('bots.move.keep', 'Keep, no reminders')}
              </Button>
            ) : status.role === 'old' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void press({ action: 'cancel', botId: bot.id })}
              >
                {t('bots.move.cancel', 'Cancel move')}
              </Button>
            ) : null}
          </span>
        }
      />
    </SettingsInsetGroup>
  )
}
