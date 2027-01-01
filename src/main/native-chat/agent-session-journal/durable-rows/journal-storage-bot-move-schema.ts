// The Move and channel cards of a bot move, declared so strict storage keeps them.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const text = lazyZodSchema(() => z.string().optional())

export const storedBotMoveCard = lazyZodSchema(() =>
  z.object({
    kind: z.string(),
    botId: z.string(),
    botName: z.string(),
    to: text,
    toName: text,
    bytes: z.number().optional(),
    channel: text,
    reason: text,
    ready: z.array(z.string()).optional(),
    setup: z.array(z.string()).optional(),
    text: z.string()
  })
)
