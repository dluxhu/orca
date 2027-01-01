// The records a full export adds to a moved bot's package: the bot's own settings and what the
// owner should know. Items, chats and files are carried as a move carries them (`moving/`).
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { BotSchema } from '../../shared/bots/core/bot-record-schemas'
import { BotFullMigrationNotesSchema } from '../../shared/bots/bot-migration-full'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { BOT_ITEMS_MIGRATIONS } from './items/bot-items-schema'
import {
  BotFullExportIdSchema,
  BotFullExportItemRowsSchema,
  BotFullExportWorkRowsSchema,
  withinLimits
} from './bot-migration-full-rows'
import { BotMoveAutomationsSchema } from './moving/bot-move-automations'
import { BotMoveChatsSchema } from './moving/bot-move-chats'
import { BotMoveLookAroundSchema } from './moving/bot-move-look-around'
import { BotMovePackageError } from './moving/bot-move-package'
import type { BotMoveRow } from './moving/bot-move-rows'

export const BOT_FULL_EXPORT_RECORD_PATH = 'record/export.json'

/** The row stores the file carries, at the schema version each is written in. */
export function botFullExportRowSchemas(): Record<string, number> {
  return { items: BOT_ITEMS_MIGRATIONS.length, work: 1 }
}

const MAX_BOT_CHARS = 1024 * 1024

export const BotFullExportRecordSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    exportedAt: z.iso.datetime(),
    // Written into the bot's memory as part of a line.
    source: z
      .string()
      .min(1)
      .max(256)
      .refine((name) => !/\p{Cc}/u.test(name)),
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
    }).refine((bot) => JSON.stringify(bot).length <= MAX_BOT_CHARS),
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

/** Where each record is in the file, and the most bytes it may take: each is read whole. */
const RECORDS = {
  record: { path: BOT_FULL_EXPORT_RECORD_PATH, maxBytes: 64 * 1024 * 1024 },
  chats: { path: 'record/chats.json', maxBytes: 64 * 1024 * 1024 },
  automations: { path: 'record/automations.json', maxBytes: 64 * 1024 * 1024 },
  // Orca keeps every bot's in memory and writes them as one file.
  lookAround: { path: 'record/look-around.json', maxBytes: 4 * 1024 * 1024 },
  items: { path: 'rows/items.json', maxBytes: 64 * 1024 * 1024 },
  work: { path: 'rows/work.json', maxBytes: 64 * 1024 * 1024 }
} as const

type RecordName = keyof typeof RECORDS

const hasTwice = (values: readonly string[]): boolean => new Set(values).size !== values.length

/** Every rule the records meet on either side, so a file that is written also opens. */
function parseRecords(raw: Record<RecordName, unknown>) {
  if (!Object.values(raw).every((value) => withinLimits(value))) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  const records = {
    record: BotFullExportRecordSchema.parse(raw.record),
    chats: BotMoveChatsSchema.parse(raw.chats),
    automations: BotMoveAutomationsSchema.parse(raw.automations),
    lookAround: BotMoveLookAroundSchema.parse(raw.lookAround),
    items: BotFullExportItemRowsSchema.parse(raw.items),
    work: BotFullExportWorkRowsSchema.parse(raw.work)
  }
  const { record, chats, automations, items, work } = records
  const owner = record.bot.id
  const chatIds = chats.chats.map((chat) => chat.sessionId)
  const uids = items.items.map((item) => item.uid)
  // Each gets a new id by its old one, so none may stand for two things.
  const ids = [owner, ...chatIds, ...uids, ...work.map((row) => row.id)]
  z.array(BotFullExportIdSchema).parse([
    owner,
    ...record.automationIds,
    ...chatIds,
    ...automations.flatMap(({ chatSessionId }) => chatSessionId ?? [])
  ])
  const known = new Set(uids)
  if (
    hasTwice(ids) ||
    hasTwice(items.links.map((link) => JSON.stringify([link.item_uid, link.kind, link.ref]))) ||
    hasTwice(work.map((row) => JSON.stringify([row.source, row.external_id, row.generation]))) ||
    [...items.items.map((item) => item.owner_bot_id), ...work.map((row) => row.bot_id)].some(
      (id) => id !== owner
    ) ||
    [...items.links, ...items.events].some((row) => !known.has(row.item_uid)) ||
    record.automationIds.length !== automations.length
  ) {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
  return records
}
export type BotFullExportRecords = ReturnType<typeof parseRecords>

/** The records as the package holds them. */
export function botFullExportRecordEntries(
  raw: Record<RecordName, unknown>
): { path: string; bytes: Buffer }[] {
  const records = parseRecords(raw)
  return Object.entries(RECORDS).map(([name, { path, maxBytes }]) => {
    const bytes = Buffer.from(JSON.stringify(Reflect.get(records, name)), 'utf8')
    if (bytes.length > maxBytes) {
      throw new BotMovePackageError('bot-move-package-size-limit')
    }
    return { path, bytes }
  })
}

/** Every record of an opened file, each checked before anything on this computer changes. */
export async function readBotFullExportRecords(staging: string): Promise<BotFullExportRecords> {
  const read = async (name: RecordName): Promise<unknown> => {
    const path = join(staging, ...RECORDS[name].path.split('/'))
    if ((await stat(path)).size > RECORDS[name].maxBytes) {
      throw new BotMovePackageError('bot-move-package-unreadable')
    }
    return JSON.parse(await readFile(path, 'utf8'))
  }
  try {
    return parseRecords({
      record: await read('record'),
      chats: await read('chats'),
      automations: await read('automations'),
      lookAround: await read('lookAround'),
      items: await read('items'),
      work: await read('work')
    })
  } catch {
    throw new BotMovePackageError('bot-move-package-unreadable')
  }
}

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

/** An item's link to an automation follows it to its new id; to one that stayed behind, it goes. */
export function relinked(
  links: BotMoveRow[],
  automationIds: ReadonlyMap<string, string>,
  leftOut: string[]
): BotMoveRow[] {
  const kept = links.flatMap((link) => {
    const ref = link.kind === 'automation' ? automationIds.get(String(link.ref)) : link.ref
    return ref === undefined ? [] : [{ ...link, ref }]
  })
  if (kept.length < links.length) {
    leftOut.push(`Links of items to automations that stay behind (${links.length - kept.length})`)
  }
  return kept
}
