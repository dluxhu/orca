// The new computer's record of a move and the package's own records, as they are read back: a
// record that doesn't parse fails the step that reads it, never reads as no move.
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BOT_MOVE_CHAT_AGENTS } from './bot-move-chats'

export const BotMoveStateSchema = lazyZodSchema(() =>
  z.object({
    moveId: z.string(),
    botId: z.string(),
    sourceDevice: z.string().nullable(),
    oldBotId: z.string(),
    oldBotName: z.string(),
    sourceName: z.string(),
    package: z.object({ sha256: z.string(), key: z.string(), bytes: z.number() }).optional(),
    unpacking: z
      .object({
        homeChat: z.string().nullable(),
        chats: z.array(z.string()),
        written: z.array(
          z.object({
            agent: z.enum(BOT_MOVE_CHAT_AGENTS),
            temp: z.string(),
            destination: z.string(),
            placed: z.record(z.string(), z.string()).optional(),
            folderMade: z.boolean().optional()
          })
        ),
        homeCopied: z.boolean().optional(),
        itemUids: z.array(z.string()),
        workIds: z.array(z.string()),
        automationIds: z.array(z.string()).optional(),
        lookAround: z.literal(true).optional()
      })
      .optional(),
    imported: z.literal(true).optional(),
    abandoned: z.literal(true).optional(),
    done: z.literal(true).optional()
  })
)

export const BotMoveRecordSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    checklist: z.array(z.string()),
    avatarUpload: z.boolean()
  })
)

/** Rows as a package carries them, read back on the new computer. */
export const BotMoveRowsSchema = lazyZodSchema(() => z.array(z.record(z.string(), z.unknown())))
export const BotMoveItemRowsSchema = lazyZodSchema(() =>
  z.object({ items: BotMoveRowsSchema, links: BotMoveRowsSchema, events: BotMoveRowsSchema })
)
