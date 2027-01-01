// What an exported bot file holds, in the words the export and import windows show.
import type { Translate } from '@/i18n/use-translate'
import type {
  BotFullImportReport,
  BotFullMigrationReport,
  BotPlainExportResult
} from '../../../../../shared/bots/bot-migration-full'
import type { BotMigrationImportReport } from '../../../../../shared/bots/bot-migration-report'
import { botErrorMessage, botErrorText } from '../core/bot-presentation'

export type BotFileContents = {
  carried: string[]
  signInAgain: string[]
  leftOut: string[]
}

const files = (t: Translate, count: number): string =>
  t('bots.file.files', '{{count}} files', { count, defaultValue_one: '{{count}} file' })
const chats = (t: Translate, count: number): string =>
  t('bots.file.chats', '{{count}} chats', { count, defaultValue_one: '{{count}} chat' })
const openItems = (t: Translate, count: number): string =>
  t('bots.file.openItems', '{{count}} open items', {
    count,
    defaultValue_one: '{{count}} open item'
  })
const closedItems = (t: Translate, count: number): string =>
  t('bots.file.closedItems', '{{count}} closed items', {
    count,
    defaultValue_one: '{{count}} closed item'
  })
const automations = (t: Translate, count: number): string =>
  t('bots.file.automations', '{{count}} automations', {
    count,
    defaultValue_one: '{{count}} automation'
  })

const tools = (t: Translate, count: number): string =>
  t('bots.file.tools', '{{count}} tools', { count, defaultValue_one: '{{count}} tool' })

export function fullContents(
  t: Translate,
  report: Omit<BotFullMigrationReport, 'bot'> | BotFullImportReport
): BotFileContents {
  return {
    carried: [
      files(t, report.files),
      chats(t, report.chats),
      openItems(t, report.openItems),
      closedItems(t, report.closedItems),
      automations(t, report.automations.length)
    ],
    signInAgain: report.signInAgain,
    leftOut: report.leftOut
  }
}

export function plainExportContents(t: Translate, result: BotPlainExportResult): BotFileContents {
  return {
    carried: [
      files(t, result.files),
      openItems(t, result.openItems),
      automations(t, result.automations)
    ],
    signInAgain: result.signInAgain,
    leftOut: result.leftOut
  }
}

export function plainImportContents(
  t: Translate,
  report: BotMigrationImportReport
): BotFileContents {
  return {
    carried: [
      files(t, report.migrated.files),
      openItems(t, report.migrated.items.length),
      automations(t, report.migrated.automations.length),
      // A tool can start a command on this computer.
      ...(report.migrated.tools.length > 0 ? [tools(t, report.migrated.tools.length)] : [])
    ],
    signInAgain: report.secretsRequired.map(
      ({ target, names }) => `${target}: ${names.join(', ')}`
    ),
    leftOut: [
      ...report.skipped.map(({ name, reason }) => `${name}: ${reason}`),
      ...report.warnings.map(({ name, reason }) => `${name}: ${reason}`)
    ]
  }
}

/** The host words these refusals for people, but for the code of a name in use. */
export function botFileErrorText(error: unknown): string {
  return error instanceof Error && error.message === 'bot_name_taken'
    ? botErrorMessage(error)
    : botErrorText(error)
}
