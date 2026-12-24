// The records a full export adds to a moved bot's package: the bot's own settings and what the
// owner should know. Items, chats and files are carried as a move carries them (`moving/`).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { BotSchema } from '../../shared/bots/bot-record-schemas'
import { BotFullMigrationNotesSchema } from '../../shared/bots/bot-migration-full'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotMoveAutomationsSchema } from './moving/bot-move-automations'
import { BotMoveChatsSchema } from './moving/bot-move-chats'
import { BotMoveLookAroundSchema } from './moving/bot-move-look-around'
import { BotMovePackageError } from './moving/bot-move-package'

export const BOT_FULL_EXPORT_RECORD_PATH = 'record/export.json'

/** The row stores the file carries, at the schema version each is written in. */
export function botFullExportRowSchemas(): Record<string, number> {
  return { items: BOT_ITEMS_MIGRATIONS.length, work: 1 }
}

export const BotFullExportRecordSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    exportedAt: z.iso.datetime(),
    source: z.string().min(1).max(256),
    bot: BotSchema.pick({
      id: true,
      name: true,
      agent: true,
      avatar: true,
      avatarColor: true,
      avatarOutfit: true,
      permissionMode: true,
      launch: true,
      notifications: true,
      members: true,
      lookAround: true,
      tidyUp: true,
      itemsStale: true
    }),
    /** Home files that can be run, by their path in the home. */
    executables: z.array(z.string()).max(100_000),
    /** Home folders with nothing in them. */
    emptyFolders: z.array(z.string()).max(100_000),
    /** The old id of each entry of record/automations.json: items link to it. */
    automationIds: z.array(z.string()).max(1000),
    notes: BotFullMigrationNotesSchema
  })
)
export type BotFullExportRecord = z.infer<typeof BotFullExportRecordSchema>

const RowsSchema = lazyZodSchema(() => z.array(z.record(z.string(), z.unknown())))
const ItemRowsSchema = lazyZodSchema(() =>
  z.object({ items: RowsSchema, links: RowsSchema, events: RowsSchema })
)

async function readRecord<T>(staging: string, path: string, schema: z.ZodType<T>): Promise<T> {
  try {
    return schema.parse(JSON.parse(await readFile(join(staging, ...path.split('/')), 'utf8')))
  } catch {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
}

/** Every record of an opened file, each checked before anything on this computer changes. */
export async function readBotFullExportRecords(staging: string) {
  const [record, chats, automations, lookAround, items, work] = await Promise.all([
    readRecord(staging, BOT_FULL_EXPORT_RECORD_PATH, BotFullExportRecordSchema),
    readRecord(staging, 'record/chats.json', BotMoveChatsSchema),
    readRecord(staging, 'record/automations.json', BotMoveAutomationsSchema),
    readRecord(staging, 'record/look-around.json', BotMoveLookAroundSchema),
    readRecord(staging, 'rows/items.json', ItemRowsSchema),
    readRecord(staging, 'rows/work.json', RowsSchema)
  ])
  return { record, chats, automations, lookAround, items, work }
}
export type BotFullExportRecords = Awaited<ReturnType<typeof readBotFullExportRecords>>

/** Open and closed items, counted from their rows. */
export function countBotItemRows(items: readonly Record<string, unknown>[]): {
  openItems: number
  closedItems: number
} {
  const closedItems = items.filter((item) =>
    ['done', 'canceled'].includes(String(item.status))
  ).length
  return { openItems: items.length - closedItems, closedItems }
}
