import type React from 'react'
import { useId, useState } from 'react'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/lib/notifications/reset-undo'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { getStatusBarUsageFormatEntry } from './appearance-status-bar-usage-format-search'
import { SettingsRow } from '../form-controls/SettingsFormControls'

type StatusBarUsageFormatSettingProps = {
  format: StatusBarUsageFormat
  onChange: (format: StatusBarUsageFormat) => void
}

/** The built-in Detailed text as a template: the field starts from it while the setting is empty. */
export const DEFAULT_USAGE_TEMPLATE =
  '[{5h}][ {5h.reset}][[ · ]][{7d}][ {7d.reset}][[ · ]][{fable} Fable][[ · ]][{30d}][ {30d.reset}][[ · ]][{buckets}][[ · ]][{balance}]'

/** Template editor for the footer usage text. */
export function StatusBarUsageFormatSetting({
  format,
  onChange
}: StatusBarUsageFormatSettingProps): React.JSX.Element {
  const t = useTranslate()
  const hintId = useId()
  const placeholders: readonly [string, string][] = [
    [
      '{provider}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.provider',
        'provider name'
      )
    ],
    [
      '{plan}',
      t('auto.components.settings.StatusBarUsageFormatSetting.placeholder.plan', 'plan (Codex)')
    ],
    [
      '{5h} {7d} {fable} {30d}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.windows',
        'window percentage'
      )
    ],
    [
      '{5h.reset}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.reset',
        'time until reset, e.g. 3h 15m'
      )
    ],
    [
      '{5h.resetAt}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.resetAt',
        'reset clock time, e.g. 20:50'
      )
    ],
    [
      '{5h.time%}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.timePercent',
        'share of the window passed (Used) or left (Remaining), e.g. 35%'
      )
    ],
    [
      '{buckets}',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.namedUsagePools',
        'named usage pools, e.g. Antigravity and Cursor plan pools'
      )
    ],
    [
      '[ … ]',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.optional',
        'dropped when a placeholder inside is empty'
      )
    ],
    [
      '[[ … ]]',
      t(
        'auto.components.settings.StatusBarUsageFormatSetting.placeholder.separator',
        'separator, shown only between two shown [ … ] groups'
      )
    ]
  ]
  const entry = getStatusBarUsageFormatEntry()
  const hasTemplate = format.template.trim().length > 0
  // Why a draft: an empty setting means the built-in text, so the field shows that as a template;
  // clearing the field while typing must not snap the default back in.
  const [draft, setDraft] = useState(() => (hasTemplate ? format.template : DEFAULT_USAGE_TEMPLATE))
  // Why: a saved value that changes to something other than the field's text came from elsewhere (e.g. sync).
  const [seen, setSeen] = useState(format.template)
  if (format.template !== seen) {
    setSeen(format.template)
    if (format.template !== draft) {
      setDraft(hasTemplate ? format.template : DEFAULT_USAGE_TEMPLATE)
    }
  }
  const save = (template: string, shown: string): void => {
    setDraft(shown)
    onChange({ ...format, template })
  }
  const offerUndo = useResetUndo({
    label: entry.title,
    atDefault: format.template === '' && draft === DEFAULT_USAGE_TEMPLATE
  })

  return (
    <div className="space-y-2">
      <SettingsRow
        alignTop
        label={entry.title}
        description={entry.description}
        control={
          hasTemplate || draft !== DEFAULT_USAGE_TEMPLATE ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                save('', DEFAULT_USAGE_TEMPLATE)
                // Nothing saved was reset: put back only the text, not this moment's provider formats.
                offerUndo(() => (hasTemplate ? save(format.template, draft) : setDraft(draft)))
              }}
            >
              {t('auto.components.settings.StatusBarUsageFormatSetting.reset', 'Reset')}
            </Button>
          ) : null
        }
      />
      {/* Why full-width: templates run long, and the row's control slot would truncate them. */}
      <Input
        aria-label={entry.title}
        aria-describedby={hintId}
        value={draft}
        spellCheck={false}
        variant="code"
        className="h-8"
        onChange={(event) => save(event.target.value, event.target.value)}
      />
      <span id={hintId} className="sr-only">
        {t(
          'auto.components.settings.StatusBarUsageFormatSetting.previewBuiltin',
          'Leave empty to use Orca’s built-in format.'
        )}
      </span>
      <div className="pb-[9px] text-2xs text-muted-foreground">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {placeholders.map(([token, label]) => (
            <div key={token} className="contents">
              <dt className="font-mono">{token}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  )
}
