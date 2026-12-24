import { Fragment } from 'react'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { BotFileContents } from './bot-file-report'

function Lines({ lines }: { lines: readonly string[] }): React.JSX.Element {
  return (
    <ul className="flex flex-col gap-1">
      {lines.map((line, index) => (
        // Two chats may share a name, so a line alone is no key.
        <li key={`${index}:${line}`} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  )
}

/** What a bot file carries, what must be signed in again and what stays behind. */
export function BotFileContentsList({
  contents,
  secretLines
}: {
  contents: BotFileContents
  secretLines?: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  const { carried, signInAgain, leftOut } = contents
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <p className="text-[13px]">
        <span className="text-muted-foreground">{t('bots.file.carried', 'In the file:')}</span>{' '}
        {carried.map((part, index) => (
          <Fragment key={part}>
            {index > 0 && ' · '}
            <span className="whitespace-nowrap">{part}</span>
          </Fragment>
        ))}
      </p>
      {signInAgain.length > 0 && (
        <DialogDisclosure
          defaultOpen
          label={t('bots.file.signInAgain', 'Sign in again after the import ({{count}})', {
            count: signInAgain.length
          })}
        >
          <Lines lines={signInAgain} />
        </DialogDisclosure>
      )}
      {leftOut.length > 0 && (
        <DialogDisclosure
          defaultOpen
          label={t('bots.file.leftOut', 'Left out ({{count}})', { count: leftOut.length })}
        >
          <Lines lines={leftOut} />
        </DialogDisclosure>
      )}
      {secretLines && secretLines.length > 0 && (
        <DialogDisclosure
          label={t('bots.file.secretLines', 'Lines that may hold a secret ({{count}})', {
            count: secretLines.length
          })}
        >
          <Lines lines={secretLines} />
        </DialogDisclosure>
      )}
    </div>
  )
}
