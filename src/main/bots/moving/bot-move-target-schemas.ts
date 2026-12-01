// The new computer's record of a move and the package's own records, as they are read back: a
// record that doesn't parse fails the step that reads it, never reads as no move.
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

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
        transcripts: z.array(z.string()),
        homeCopied: z.boolean().optional(),
        reserving: z.array(z.string()).optional(),
        itemUids: z.array(z.string()),
        workIds: z.array(z.string())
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
