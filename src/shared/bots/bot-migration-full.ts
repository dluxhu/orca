// What a full bot export or import tells its owner: the command prints it and the app shows it.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Calls a bot's own chat is refused: the host must learn which chat asks, so each names its caller. */
export const BOT_MIGRATION_METHOD_NAMES = [
  'bots.export',
  'bots.import',
  'bots.import.file',
  'bots.import.look',
  'bots.export.file',
  'bots.export.full',
  'bots.import.full'
] as const

export const BOT_MIGRATION_MAX_LINES = 10_000
export const BOT_MIGRATION_MAX_LINE_CHARS = 2000

const Lines = () =>
  z.array(z.string().max(BOT_MIGRATION_MAX_LINE_CHARS)).max(BOT_MIGRATION_MAX_LINES)

/** What only the exporting computer can say; the counts are read from the file itself. */
export const BotFullMigrationNotesSchema = lazyZodSchema(() =>
  z.object({
    /** Apps and tools the owner signs in to again. */
    signInAgain: Lines(),
    leftOut: Lines(),
    /** `<path>:<line>` of each line in the home that looks like a secret; the file carries them. */
    secretLines: Lines()
  })
)

export type BotFullMigrationReport = z.infer<typeof BotFullMigrationNotesSchema> & {
  bot: { name: string; agent: string }
  files: number
  chats: number
  openItems: number
  closedItems: number
  workRecords: number
  /** Scheduled automations, by name; they arrive paused. */
  automations: string[]
}

export type BotFullExportResult = {
  path: string
  bytes: number
  /** Opens an encrypted file, and is kept nowhere by Orca; null for one that is not encrypted. */
  key: string | null
  report: BotFullMigrationReport
}

export type BotFullImportReport = Omit<BotFullMigrationReport, 'bot'> & {
  dryRun: boolean
  /** The computer and time the file was made. */
  source: string
  exportedAt: string
  bot: { id: string | null; name: string; agent: string; folder: string | null }
}

/** What the plain export wrote, for the window that asked. */
export type BotPlainExportResult = {
  path: string
  /** As in `BotFullExportResult`. */
  key: string | null
  files: number
  openItems: number
  automations: number
  signInAgain: string[]
  leftOut: string[]
}
