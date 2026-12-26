// Carrying the package over the Orca connection itself, the one channel two paired computers always
// share: the old computer sends it in pieces, each at the offset the new one says it holds, so a
// carry that stops (a dropped pairing, a restart on either side) goes on where it stopped. The new
// computer writes into a hidden part file and names it once whole; unpack checks it as any copy.
import { open, rename, stat, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { BotMovePeerParams } from '../../../shared/bots/bot-move-params'
import { BotMoveError, type BotMoveSourceDeps } from './bot-move-flow'

/** Bytes per piece: well under what one pairing call carries. */
export const BOT_MOVE_CHUNK_BYTES = 512 * 1024
// Pieces in a row that move nothing before the carry gives up (the other side keeps refusing).
const MAX_STALLS = 3

const PART_FILE = '.over-orca.part'
const PACKAGE_FILE = 'package.orcamove'

const ReceivedAnswer = lazyZodSchema(() => z.object({ received: z.number().int().nonnegative() }))

function received(answer: unknown): number {
  const parsed = ReceivedAnswer.safeParse(answer)
  if (!parsed.success) {
    throw new BotMoveError('The other computer didn’t say how much of the package it has.')
  }
  return parsed.data.received
}

/** Sends the packed package to the new computer's inbox, from where it stopped. */
export async function carryBotMoveOverOrca(
  deps: Pick<BotMoveSourceDeps, 'bot' | 'callPeer'>,
  input: { botId: string },
  sent: (moveId: string) => Promise<{ path: string; bytes: number } | null>
): Promise<{ bytes: number }> {
  const move = deps.bot(input.botId)?.move
  if (move?.role !== 'old') {
    throw new BotMoveError('Only the old bot carries its package.')
  }
  const packed = await sent(move.id)
  if (!packed) {
    throw new BotMoveError('Pack first: run orca bot move pack.')
  }
  const call = (params: BotMovePeerParams) => deps.callPeer(move.peer, 'bots.move.peer', params)
  let offset = received(await call({ action: 'received', moveId: move.id }))
  const file = await open(packed.path, 'r')
  try {
    let stalls = 0
    while (offset < packed.bytes) {
      const buffer = Buffer.alloc(Math.min(BOT_MOVE_CHUNK_BYTES, packed.bytes - offset))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      const next = received(
        await call({
          action: 'chunk',
          moveId: move.id,
          offset,
          data: buffer.subarray(0, bytesRead).toString('base64')
        })
      )
      stalls = next > offset ? 0 : stalls + 1
      if (stalls >= MAX_STALLS) {
        throw new BotMoveError('The other computer stopped taking the package; carry it again.')
      }
      offset = next
    }
  } finally {
    await file.close()
  }
  return { bytes: packed.bytes }
}

async function sizeOf(path: string): Promise<number | null> {
  return stat(path).then(
    (info) => info.size,
    () => null
  )
}

/** How much of the package the inbox holds: all of it once named, else the part file's bytes. */
export async function botMoveInboxReceived(inbox: string, total: number): Promise<number> {
  return (await sizeOf(join(inbox, PACKAGE_FILE))) !== null
    ? total
    : ((await sizeOf(join(inbox, PART_FILE))) ?? 0)
}

/** Writes one piece at `offset` when that is where the part file ends; any other offset writes
 *  nothing and answers what the inbox holds, so the sender goes on from there. */
export async function receiveBotMoveChunk(
  inbox: string,
  piece: { offset: number; bytes: Buffer; total: number }
): Promise<number> {
  const held = await botMoveInboxReceived(inbox, piece.total)
  if (held >= piece.total || piece.offset !== held) {
    return held
  }
  if (held + piece.bytes.length > piece.total) {
    throw new BotMoveError('That piece runs past the package’s size.')
  }
  const part = join(inbox, PART_FILE)
  const file = await open(part, 'a', 0o600)
  try {
    await file.write(piece.bytes)
    await file.sync()
  } catch (error) {
    await file.close()
    // A short write is cut back, so the next piece starts where this one did.
    await truncate(part, held).catch(() => undefined)
    throw error
  }
  await file.close()
  const now = held + piece.bytes.length
  if (now === piece.total) {
    await rename(part, join(inbox, PACKAGE_FILE))
  }
  return now
}
