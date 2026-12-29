// The two cards a move leaves: Move in the bot's chat when someone proposes it, and the channel the
// new bot proposes in its own chat. Each press calls an owner-only method; the phone and older
// clients paint `text` as a plain line.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'

export const BOT_MOVE_CARD_PRESENTATION = 'bot-move'

const line = (max: number) => z.string().trim().min(1).max(max)

export const BotMoveCardSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('move'),
      botId: z.string().min(1),
      botName: line(200),
      /** The paired server, as `--on` names it. */
      to: line(200),
      toName: line(200),
      bytes: z.number().int().nonnegative(),
      text: z.string().max(20_000)
    }),
    z.object({
      kind: z.literal('channel'),
      botId: z.string().min(1),
      botName: line(200),
      channel: line(500),
      reason: line(1000),
      ready: z.array(line(200)).max(10),
      setup: z.array(line(200)).max(10),
      text: z.string().max(20_000)
    })
  ])
)
export type BotMoveCard = z.infer<typeof BotMoveCardSchema>

export function botMoveCardBody(
  card: BotMoveCard
): AgentJournalPlainStatusItem & { botMove: BotMoveCard } {
  return {
    kind: 'status',
    text: card.text,
    presentation: BOT_MOVE_CARD_PRESENTATION,
    botMove: card
  }
}

export function botMoveCardOf(body: AgentJournalItemBody): BotMoveCard | null {
  if (!('botMove' in body)) {
    return null
  }
  const parsed = BotMoveCardSchema.safeParse(body.botMove)
  return parsed.success ? parsed.data : null
}

/** What a channel one setup step away needs, from the bot's own words for it: a button where Orca
 *  can connect it, a how-to line where only the owner can. */
export type BotMoveSetupKind = 'google' | 'connector' | 'ssh' | 'tailscale' | 'folder' | 'other'

export function botMoveSetupKind(entry: string): BotMoveSetupKind {
  const text = entry.toLowerCase()
  if (/google|gdrive/.test(text)) {
    return 'google'
  }
  if (/slack|linear|github|connector|composio/.test(text)) {
    return 'connector'
  }
  if (/\bssh\b|scp|rsync|remote login/.test(text)) {
    return 'ssh'
  }
  if (/tailscale|taildrop/.test(text)) {
    return 'tailscale'
  }
  return /shared folder|network (folder|drive|share)|smb|nfs|mount/.test(text) ? 'folder' : 'other'
}
