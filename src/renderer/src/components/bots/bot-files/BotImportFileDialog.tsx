// New bot › From an exported file: the file (and its key), what would come in, then the import.
import { useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { callBotRpc, type BotOnHost } from '@/lib/bot-hosts'
import { basename } from '@/lib/path'
import type { BotFullImportReport } from '../../../../../shared/bots/bot-migration-full'
import type { BotMigrationImportReport } from '../../../../../shared/bots/bot-migration-report'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { openCreatedBot } from '../create/bot-create-open'
import {
  botFileErrorText,
  fullContents,
  plainImportContents,
  type BotFileContents
} from './bot-file-report'
import { closeBotFileWindow } from './bot-file-open'
import { BotFileContentsList } from './BotFileContentsList'
import { BotFileProgress } from './BotFileProgress'
import { useStepFocus } from './use-step-focus'

const HERE: BotOnHost = { hostId: LOCAL_EXECUTION_HOST_ID }

type Chosen = { path: string; full: boolean; encrypted: boolean }
type Answer = {
  bot: { id: string | null; name: string }
  contents: BotFileContents
  /** The bot this file made before is still here. */
  reimported?: boolean
}

export function BotImportFileDialog(): React.JSX.Element {
  const t = useTranslate()
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<Answer | null>(null)
  const [stage, setStage] = useState<'idle' | 'picking' | 'reading' | 'importing'>('idle')
  const [error, setError] = useState<string | null>(null)
  const fieldRef = useRef<HTMLInputElement>(null)
  // The preview is read first; a refusal goes back to the field it is about.
  const titleRef = useStepFocus(
    preview ? `preview ${stage}` : stage,
    stage === 'idle' && (error || !preview) ? fieldRef : null
  )
  const keyId = useId()
  const nameId = useId()
  const working = stage !== 'idle'
  const addsToHere =
    preview?.reimported === true && name.trim().toLowerCase() === preview.bot.name.toLowerCase()

  const ask = async (file: Chosen, options: { dryRun?: true; name?: string }): Promise<Answer> => {
    const params = { path: file.path, ...(file.encrypted ? { key: key.trim() } : {}), ...options }
    if (file.full) {
      const { report } = await callBotRpc<{ report: BotFullImportReport }>(
        HERE,
        'bots.import.full',
        params
      )
      return { bot: report.bot, contents: fullContents(t, report) }
    }
    const { report } = await callBotRpc<{ report: BotMigrationImportReport }>(
      HERE,
      'bots.import.file',
      params
    )
    return {
      bot: report.bot,
      contents: plainImportContents(t, report),
      reimported: report.reimported
    }
  }

  const during = async (work: () => Promise<void>): Promise<void> => {
    setError(null)
    try {
      await work()
    } catch (failure) {
      setError(botFileErrorText(failure))
    }
    setStage('idle')
  }

  const look = async (file: Chosen): Promise<void> => {
    setStage('reading')
    const answer = await ask(file, { dryRun: true })
    setName(answer.bot.name)
    setPreview(answer)
  }

  const choose = () =>
    during(async () => {
      setStage('picking')
      const path = await window.api.shell.pickAttachment()
      if (!path) {
        return
      }
      setChosen(null)
      setKey('')
      setStage('reading')
      const file = {
        path,
        ...(await callBotRpc<Omit<Chosen, 'path'>>(HERE, 'bots.import.look', { path }))
      }
      setChosen(file)
      if (!file.encrypted) {
        await look(file)
      }
    })

  const bringIn = () =>
    during(async () => {
      if (!chosen || !preview) {
        return
      }
      setStage('importing')
      const typed = name.trim()
      if (!chosen.full && typed.toLowerCase() !== preview.bot.name.toLowerCase()) {
        // The file may have made a bot under this name before: then the preview was not about it.
        const again = await ask(chosen, { dryRun: true, name: typed })
        if (again.reimported) {
          setPreview(again)
          return
        }
      }
      const { bot, contents } = await ask(chosen, { name: typed })
      const foreseen = new Set(preview.contents.leftOut)
      const news = contents.leftOut.filter((line) => !foreseen.has(line))
      if (news.length > 0) {
        toast.warning(t('bots.importFile.also', 'Some of {{name}} was left out', bot), {
          description: news.join('\n'),
          duration: Infinity
        })
      }
      await refreshBotHost(LOCAL_EXECUTION_HOST_ID).catch(() => {})
      const made = readHostBots(LOCAL_EXECUTION_HOST_ID).find((entry) => entry.id === bot.id)
      closeBotFileWindow()
      if (made) {
        await openCreatedBot(made)
      }
    })

  const submit = (): void => {
    if (working) {
      return
    }
    if (preview) {
      void bringIn()
    } else if (chosen?.encrypted) {
      void during(() => look(chosen))
    } else {
      void choose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && closeBotFileWindow()}>
      <DialogContent size="form" scrollable busy={working}>
        <DialogHeader>
          <DialogTitle>
            <span ref={titleRef} tabIndex={-1} className="outline-none">
              {preview
                ? t('bots.importFile.previewTitle', 'Import {{name}}?', preview.bot)
                : t('bots.importFile.title', 'Import a bot from a file')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {addsToHere
              ? t(
                  'bots.importFile.againDescription',
                  'This file already made this bot here. Only its missing files are put back. Change the name to make another bot.'
                )
              : preview
                ? t(
                    'bots.importFile.previewDescription',
                    'Its automations and Look Around arrive paused.'
                  )
                : t(
                    'bots.importFile.description',
                    'Only import a file you made yourself. It can hold tools and scripts that the bot runs.'
                  )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          {preview ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={nameId}>{t('bots.importFile.name', 'Name')}</Label>
              <Input
                ref={fieldRef}
                id={nameId}
                value={name}
                maxLength={200}
                disabled={working}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          ) : chosen ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={chosen.path}>
                  {basename(chosen.path)}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={working}
                  onClick={() => void choose()}
                >
                  {t('bots.importFile.another', 'Choose another…')}
                </Button>
              </div>
              {chosen.encrypted && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={keyId}>{t('bots.importFile.key', 'Key')}</Label>
                  <Input
                    ref={fieldRef}
                    id={keyId}
                    type="password"
                    variant="code"
                    value={key}
                    disabled={working}
                    autoComplete="off"
                    aria-describedby={`${keyId}-note`}
                    onChange={(event) => setKey(event.target.value)}
                  />
                  <p id={`${keyId}-note`} className="text-xs text-muted-foreground">
                    {t('bots.importFile.keyNote', 'Shown when the file was exported.')}
                  </p>
                </div>
              )}
            </>
          ) : null}
          <BotFileProgress>
            {stage === 'reading'
              ? t('bots.importFile.reading', 'Reading the file.')
              : stage === 'importing' &&
                t('bots.importFile.importing', 'Importing. A large bot takes a few minutes.')}
          </BotFileProgress>
          {error && <DialogError>{error}</DialogError>}
          {preview && (
            <BotFileContentsList
              label={
                addsToHere
                  ? t('bots.importFile.inFile', 'In the file:')
                  : t('bots.importFile.comesIn', 'Comes in:')
              }
              contents={preview.contents}
            />
          )}
          <DialogFooter>
            <DialogCancel />
            <Button
              type="submit"
              size="sm"
              disabled={
                working || (preview ? !name.trim() : chosen?.encrypted === true && !key.trim())
              }
            >
              {preview
                ? t('bots.importFile.run', 'Import')
                : chosen?.encrypted
                  ? t('bots.importFile.preview', 'Preview')
                  : t('bots.importFile.choose', 'Choose file…')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
