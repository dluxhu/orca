import { FileDown } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { SettingsInsetGroup, SettingsInsetRow } from '../settings-view/BotSettingsRows'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { openBotFileExport } from './bot-file-open'

/** Computer page › Export. The file is written on the bot's own computer, so only that one offers it. */
export function BotExportSection({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const host = useBotHostLabel(bot.hostId)
  if (isWebClientLocation()) {
    return null
  }
  return (
    <SettingsInsetGroup>
      <SettingsInsetRow
        icon={<FileDown />}
        title={t('bots.export.row', 'Export to a file')}
        wrapDetail
        detail={
          host
            ? t('bots.export.rowOnHost', 'Export it in Orca on {{host}}.', { host })
            : t('bots.export.rowDetail', 'A copy of this bot for another computer or a backup.')
        }
        end={
          host ? undefined : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openBotFileExport(bot)}
            >
              {t('bots.export.open', 'Export…')}
            </Button>
          )
        }
      />
    </SettingsInsetGroup>
  )
}
