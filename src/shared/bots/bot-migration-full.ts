// What a full bot export or import tells its owner: the command prints it and the app shows it.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const Lines = () => z.array(z.string().max(2000)).max(10_000)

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
  /** Opens the file; kept nowhere by Orca. */
  key: string
  report: BotFullMigrationReport
}

export type BotFullImportReport = Omit<BotFullMigrationReport, 'bot'> & {
  dryRun: boolean
  /** The computer and time the file was made. */
  source: string
  exportedAt: string
  bot: { id: string | null; name: string; agent: string; folder: string | null }
}
