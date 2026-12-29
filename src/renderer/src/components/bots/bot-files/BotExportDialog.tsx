// Bot settings › Computer › Export: which copy, with a key or without, into which folder, then the key
// and what stayed behind.
import { useId, useState } from 'react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { getShowInFileManagerLabel } from '@/lib/files/os-open/local-file-manager-label'
import { joinPath } from '@/lib/path'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotFullExportResult,
  BotPlainExportResult
} from '../../../../../shared/bots/bot-migration-full'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  botFileErrorText,
  fullContents,
  plainExportContents,
  type BotFileContents
} from './bot-file-report'
import { closeBotFileWindow } from './bot-file-open'
import { BotFileContentsList } from './BotFileContentsList'
import { BotFileProgress } from './BotFileProgress'
import { useStepFocus } from './use-step-focus'

type Copy = 'full' | 'plain'
type Exported = {
  path: string
  key: string | null
  contents: BotFileContents
  secretLines: string[]
}

/** Dated to the second, so an export never lands on an earlier one. */
function exportFileName(name: string, plain: boolean, at = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0')
  const day = [at.getFullYear(), two(at.getMonth() + 1), two(at.getDate())].join('-')
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join('')
  const safe = name.replace(/[^\p{L}\p{N} _-]+/gu, '-').slice(0, 60)
  return `${safe} ${day} ${time}.${plain ? 'json' : 'orcabot'}`
}

function CopyChoice(props: { value: Copy; title: string; note: string }): React.JSX.Element {
  const id = useId()
  return (
    <div className="flex items-start gap-2">
      <RadioGroupItem
        id={id}
        value={props.value}
        className="mt-0.5"
        aria-describedby={`${id}-note`}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={id}>{props.title}</Label>
        <p id={`${id}-note`} className="text-xs text-muted-foreground">
          {props.note}
        </p>
      </div>
    </div>
  )
}

function EncryptChoice(props: {
  checked: boolean
  disabled: boolean
  warn: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={props.checked}
          disabled={props.disabled}
          aria-describedby={props.warn ? `${id}-warning` : undefined}
          onCheckedChange={(next) => props.onChange(next === true)}
        />
        <Label htmlFor={id}>{t('bots.export.encrypt', 'Encrypt the file with a key')}</Label>
      </div>
      {props.warn && (
        <DialogWarning id={`${id}-warning`}>
          {t(
            'bots.export.openWarning',
            'Anyone with the file can read all chats and files, which can hold secrets.'
          )}
        </DialogWarning>
      )}
    </div>
  )
}

export function BotExportDialog({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [copy, setCopy] = useState<Copy>('full')
  // Null until the owner chooses: everything can hold secrets, the basics leave them out.
  const [chosenEncrypt, setChosenEncrypt] = useState<boolean | null>(null)
  const encrypt = chosenEncrypt ?? copy === 'full'
  const [stage, setStage] = useState<'idle' | 'picking' | 'packing'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [exported, setExported] = useState<Exported | null>(null)
  const working = stage !== 'idle'
  const titleRef = useStepFocus(exported ? 'done' : working ? 'working' : 'choose')

  const pack = async (folder: string): Promise<void> => {
    setStage('packing')
    const params = {
      bot: bot.id,
      path: joinPath(folder, exportFileName(bot.name, copy === 'plain' && !encrypt)),
      encrypt
    }
    if (copy === 'full') {
      const { path, key, report } = await callBotRpc<BotFullExportResult>(
        bot,
        'bots.export.full',
        params
      )
      const { secretLines } = report
      setExported({ path, key, contents: fullContents(t, report), secretLines })
    } else {
      const result = await callBotRpc<BotPlainExportResult>(bot, 'bots.export.file', params)
      setExported({
        path: result.path,
        key: result.key,
        contents: plainExportContents(t, result),
        secretLines: []
      })
    }
  }

  const run = async (): Promise<void> => {
    setError(null)
    setStage('picking')
    try {
      const folder = await window.api.shell.pickDirectory({})
      if (folder) {
        await pack(folder)
      }
    } catch (failure) {
      setError(botFileErrorText(failure))
    }
    setStage('idle')
  }

  // The key is shown once, so only Done closes it.
  const keepOpen = (event: Event): void => {
    if (exported?.key) {
      event.preventDefault()
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && closeBotFileWindow()}>
      <DialogContent
        size="form"
        scrollable
        busy={working}
        onInteractOutside={keepOpen}
        onEscapeKeyDown={keepOpen}
      >
        <DialogHeader>
          <DialogTitle>
            <span ref={titleRef} tabIndex={-1} className="outline-none">
              {exported
                ? t('bots.export.doneTitle', '{{name}} is exported', { name: bot.name })
                : t('bots.export.title', 'Export {{name}}', { name: bot.name })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {exported
              ? exported.key
                ? t('bots.export.doneKey', 'Copy the key now and keep it apart from the file.')
                : t('bots.export.doneOpen', 'Anyone who has this file can read it.')
              : t('bots.export.description', 'The bot stays here as it is.')}
          </DialogDescription>
        </DialogHeader>
        {exported ? (
          <ExportedFile exported={exported} />
        ) : (
          <div className="flex flex-col gap-3 py-1">
            <RadioGroup
              value={copy}
              disabled={working}
              onValueChange={(value) => setCopy(value === 'plain' ? 'plain' : 'full')}
              aria-label={t('bots.export.what', 'What to export')}
            >
              <div className="flex flex-col gap-3">
                <CopyChoice
                  value="full"
                  title={t('bots.export.full', 'Everything')}
                  note={t(
                    'bots.export.fullNote',
                    'All files, chats, items with their history, and automations.'
                  )}
                />
                <CopyChoice
                  value="plain"
                  title={t('bots.export.plain', 'The basics')}
                  note={t(
                    'bots.export.plainNote',
                    'Soul, memory, skills, tools, open items, automations and a Home Chat summary.'
                  )}
                />
              </div>
            </RadioGroup>
            <EncryptChoice
              checked={encrypt}
              disabled={working}
              warn={copy === 'full' && !encrypt}
              onChange={setChosenEncrypt}
            />
          </div>
        )}
        <BotFileProgress>
          {stage === 'packing' &&
            t('bots.export.working', 'Exporting. A large bot takes a few minutes.')}
        </BotFileProgress>
        {error && <DialogError>{error}</DialogError>}
        <DialogFooter
          start={
            exported ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void window.api.shell.openInFileManager(exported.path, LOCAL_EXECUTION_HOST_ID)
                }
              >
                {getShowInFileManagerLabel(window.api.platform.get().platform, t)}
              </Button>
            ) : undefined
          }
        >
          {exported ? (
            <Button type="button" size="sm" onClick={closeBotFileWindow}>
              {t('bots.export.close', 'Done')}
            </Button>
          ) : (
            <>
              <DialogCancel />
              <Button type="button" size="sm" disabled={working} onClick={() => void run()}>
                {t('bots.export.run', 'Export to a folder…')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ExportedFile({ exported }: { exported: Exported }): React.JSX.Element {
  const t = useTranslate()
  const keyId = useId()
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {exported.key && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={keyId}>{t('bots.export.key', 'Key')}</Label>
          <div className="flex items-center gap-2">
            <Input
              id={keyId}
              variant="code"
              readOnly
              value={exported.key}
              aria-describedby={`${keyId}-note`}
              onFocus={(event) => event.target.select()}
            />
            <CopyTextButton
              showLabel
              variant="outline"
              size="sm"
              text={exported.key}
              label={t('bots.export.copyKey', 'Copy key')}
            />
          </div>
          <DialogWarning id={`${keyId}-note`}>
            {t(
              'bots.export.keyNote',
              'Orca keeps no copy. Without this key nobody can open the file, and it cannot be recovered later.'
            )}
          </DialogWarning>
        </div>
      )}
      <div className="flex flex-col gap-0.5 text-[13px]">
        <span className="text-muted-foreground">{t('bots.export.savedTo', 'Saved to')}</span>
        <span className="font-mono text-xs break-all">{exported.path}</span>
      </div>
      <BotFileContentsList
        label={t('bots.export.carried', 'In the file:')}
        contents={exported.contents}
        secretLines={exported.secretLines}
      />
    </div>
  )
}
