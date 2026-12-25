// What the rows of a full export may hold. A file without a key is easy to edit by hand, and one row
// with text SQLite can't read as JSON would fail item reads for every bot on this computer.
import * as z from 'zod'
import { BOT_ITEM_LINK_KINDS, BOT_ITEM_STATUSES } from '../../shared/bots/bot-items'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const MAX_CELL_CHARS = 1_000_000
// SQLite reads JSON up to 1000 levels deep.
const MAX_JSON_DEPTH = 100

function withinDepth(value: unknown, left = MAX_JSON_DEPTH): boolean {
  return (
    typeof value !== 'object' ||
    value === null ||
    (left > 0 && Object.values(value).every((entry) => withinDepth(entry, left - 1)))
  )
}

function jsonOf(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return withinDepth(value) ? value : undefined
  } catch {
    return undefined
  }
}

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const Text = () => z.string().max(MAX_CELL_CHARS)
const Id = () =>
  z
    .string()
    .min(1)
    .max(1000)
    // Ids are looked up as keys: one that every object has would find something that isn't an id.
    .refine((id) => !(id in Object.prototype))
const Count = () => z.number().int()
const ObjectText = () => Text().refine((text) => isObject(jsonOf(text)))
const ListText = () => Text().refine((text) => Array.isArray(jsonOf(text)))
/** A column this build doesn't name here: the insert refuses one the table lacks. */
const Cell = () => z.union([Text(), z.number(), z.null()])

/** Whom an item was added for: read back as a list of askers. */
const EventDataText = () =>
  Text().refine((text) => {
    const data = jsonOf(text)
    if (!isObject(data)) {
      return false
    }
    const actsFor: unknown = 'actsFor' in data ? data.actsFor : []
    return Array.isArray(actsFor) && actsFor.every(isObject)
  })

export const BotFullExportItemRowsSchema = lazyZodSchema(() =>
  z.object({
    items: z.array(
      z
        .object({
          uid: Id(),
          number: Count(),
          owner_bot_id: Id(),
          chat_id: Id(),
          source: ObjectText(),
          made_by: ObjectText().nullish(),
          acts_for_accounts: ListText().nullish(),
          title: Text(),
          status: z.enum(BOT_ITEM_STATUSES),
          version: Count(),
          last_event_id: Count(),
          last_activity_at: Count(),
          created_at: Count(),
          updated_at: Count()
        })
        .catchall(Cell())
    ),
    links: z.array(
      z
        .object({
          item_uid: Id(),
          kind: z.enum(BOT_ITEM_LINK_KINDS),
          ref: z.string().min(1).max(8192),
          added_event: Count()
        })
        .catchall(Cell())
        .refine(({ kind, ref }) => kind !== 'url' || /^https?:\/\//i.test(ref))
    ),
    events: z.array(
      z
        .object({
          id: Count(),
          item_uid: Id(),
          kind: Text(),
          actor: ObjectText(),
          data: EventDataText(),
          action: Count(),
          created_at: Count()
        })
        .catchall(Cell())
    )
  })
)

export const BotFullExportWorkRowsSchema = lazyZodSchema(() =>
  z.array(
    z.object({ id: Id(), bot_id: Id(), external_id: Text(), created_at: Count() }).catchall(Cell())
  )
)

/** An id the file names a chat or a bot by. */
export const BotFullExportIdSchema = lazyZodSchema(Id)
