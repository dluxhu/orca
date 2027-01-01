// The calls a bot move makes: the owner's on the bot's own computer, the bots' own steps, and the old
// side's calls to the new side over the pairing.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BOT_MAX_MEMBERS,
  BotItemsStaleSchema,
  BotMemberSchema,
  BotNotificationsSchema
} from './core/bot-record-schemas'
import { BotLookAroundSchema } from './look-around/bot-look-around'
import { BotTidyUpSchema } from './soul-memory/bot-tidy-up'

const MoveId = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))

/** bots.create's `fromMove`: made on the target by the source's Orca, for this move. */
export const BotMoveFromSchema = lazyZodSchema(() =>
  z.object({
    moveId: MoveId,
    /** The source computer's own name, for the new bot's first turn and its mail refusals. */
    sourceName: z.string().trim().min(1).max(200),
    oldBotName: z.string().trim().min(1).max(200),
    oldBotId: z.string().min(1).max(200),
    /** The record's settings bot.json mirrors or the owner chose, applied as the bot is made. */
    settings: z
      .object({
        members: z.array(BotMemberSchema).max(BOT_MAX_MEMBERS),
        notifications: BotNotificationsSchema,
        lookAround: BotLookAroundSchema.optional(),
        tidyUp: BotTidyUpSchema.optional(),
        itemsStale: BotItemsStaleSchema.optional()
      })
      .optional()
  })
)
export type BotMoveFromParams = z.infer<typeof BotMoveFromSchema>

/** `bots.move.propose`: anyone's CLI asks; the owner answers on the card it leaves in the bot's chat. */
export const BotMovePropose = lazyZodSchema(() =>
  z.object({
    /** A bot's name or id; from a bot's own chat with none, that bot. */
    bot: z.string().trim().min(1).max(200).optional(),
    callerSessionId: z.string().min(1).optional(),
    /** The paired server, as `--on` names it. */
    to: z.string().trim().min(1).max(200)
  })
)

/** The owner's presses: Move or Cancel on the bot's card, Confirm on the new bot's channel card. */
export const BotMoveOwnerAction = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({
      action: z.literal('start'),
      botId: z.string().min(1),
      to: z.string().trim().min(1).max(200)
    }),
    z.object({
      action: z.literal('cancel'),
      botId: z.string().min(1),
      force: z.literal(true).optional()
    }),
    z.object({
      action: z.literal('confirm-channel'),
      botId: z.string().min(1),
      channel: z.string().trim().min(1).max(500)
    }),
    // The owner's own hand on the bots' steps: they carry the file themselves, or the bots can't.
    z.object({ action: z.literal('pack'), botId: z.string().min(1) }),
    z.object({ action: z.literal('carry'), botId: z.string().min(1) }),
    z.object({ action: z.literal('unpack'), botId: z.string().min(1) }),
    z.object({ action: z.literal('keep-old'), botId: z.string().min(1) })
  ])
)
export type BotMoveOwnerActionParams = z.infer<typeof BotMoveOwnerAction>

/** The bots' own steps, from their chats: where the move stands, the channel proposal, pack, unpack. */
export const BotMoveStep = lazyZodSchema(() =>
  z.discriminatedUnion('step', [
    z.object({ step: z.literal('status'), callerSessionId: z.string().min(1) }),
    z.object({
      step: z.literal('propose-channel'),
      callerSessionId: z.string().min(1),
      channel: z.string().trim().min(1).max(500),
      reason: z.string().trim().min(1).max(1000),
      ready: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
      setup: z.array(z.string().trim().min(1).max(200)).max(10).optional()
    }),
    z.object({ step: z.literal('pack'), callerSessionId: z.string().min(1) }),
    z.object({ step: z.literal('carry'), callerSessionId: z.string().min(1) }),
    z.object({ step: z.literal('unpack'), callerSessionId: z.string().min(1) })
  ])
)
export type BotMoveStepParams = z.infer<typeof BotMoveStep>

/** `bots.move.peer`: the source's Orca to the target's, over the pairing. */
export const BotMovePeer = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('state'), moveId: MoveId }),
    z.object({
      action: z.literal('package'),
      moveId: MoveId,
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      bytes: z.number().int().positive()
    }),
    z.object({ action: z.literal('abandon'), moveId: MoveId }),
    /** How much of the package the new computer holds, carried over the pairing. */
    z.object({ action: z.literal('received'), moveId: MoveId }),
    /** One piece of the package at `offset`, base64 (at most 512 KiB). */
    z.object({
      action: z.literal('chunk'),
      moveId: MoveId,
      offset: z.number().int().nonnegative(),
      data: z
        .string()
        .max(700_000)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/)
    })
  ])
)
export type BotMovePeerParams = z.infer<typeof BotMovePeer>

/** `bots.move.read`: what the bot's Move section in Settings shows. Reads only; no owner check. */
export const BotMoveRead = lazyZodSchema(() =>
  z.discriminatedUnion('what', [
    z.object({ what: z.literal('servers') }),
    z.object({
      what: z.literal('preview'),
      botId: z.string().min(1),
      to: z.string().trim().min(1).max(200)
    }),
    z.object({ what: z.literal('status'), botId: z.string().min(1) })
  ])
)
export type BotMoveReadParams = z.infer<typeof BotMoveRead>

/** `bots.move.history`: the records of chats moved before packages held them. `pack` on the old bot's
 *  computer; the rest on the new bot's, where only `apply` and `undo` write. */
export const BotMoveHistory = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('pack'), bot: z.string().trim().min(1).max(200) }),
    z.object({
      action: z.enum(['check', 'apply']),
      bot: z.string().trim().min(1).max(200),
      file: z.string().min(1).max(4096),
      keyFile: z.string().min(1).max(4096)
    }),
    z.object({ action: z.literal('undo'), bot: z.string().trim().min(1).max(200) })
  ])
)
export type BotMoveHistoryParams = z.infer<typeof BotMoveHistory>
