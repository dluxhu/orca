import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotMovePeerParams } from '../../../shared/bots/bot-move-params'
import {
  BOT_MOVE_CHUNK_BYTES,
  botMoveInboxReceived,
  carryBotMoveOverOrca,
  receiveBotMoveChunk
} from './bot-move-orca-carry'

let folder: string
let inbox: string
let packagePath: string
let bytes: Buffer

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-carry-'))
  inbox = join(folder, 'inbox')
  await mkdir(inbox)
  packagePath = join(folder, 'reviewer.orcamove')
  bytes = randomBytes(BOT_MOVE_CHUNK_BYTES * 2 + 1234)
  await writeFile(packagePath, bytes)
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the carry reads only these fields of a bot.
const bot = { id: 'b1', move: { id: 'm1', role: 'old', peer: 'host-b' } } as unknown as Bot

/** The new computer's side, answering as `bots.move.peer` does; `failOn` drops that call. */
function peer(failOn?: number) {
  let calls = 0
  return async (_server: string, _method: string, raw: unknown) => {
    calls += 1
    if (calls === failOn) {
      throw new Error('pairing dropped')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test sends the peer params here.
    const params = raw as BotMovePeerParams
    const total = bytes.length
    if (params.action === 'received') {
      return { received: await botMoveInboxReceived(inbox, total) }
    }
    if (params.action === 'chunk') {
      return {
        received: await receiveBotMoveChunk(inbox, {
          offset: params.offset,
          bytes: Buffer.from(params.data, 'base64'),
          total
        })
      }
    }
    throw new Error(`unexpected ${params.action}`)
  }
}

describe('carrying a package over the Orca connection', () => {
  it('goes on where a stopped carry stopped, and names the package once whole', async () => {
    const sent = async () => ({ path: packagePath, bytes: bytes.length })
    // The third call (the second piece) is lost: the carry stops with one piece in.
    await expect(
      carryBotMoveOverOrca({ bot: () => bot, callPeer: peer(3) }, { botId: 'b1' }, sent)
    ).rejects.toThrow('pairing dropped')
    expect(await botMoveInboxReceived(inbox, bytes.length)).toBe(BOT_MOVE_CHUNK_BYTES)
    // A package in progress is hidden from unpack.
    expect((await readdir(inbox)).filter((name) => !name.startsWith('.'))).toEqual([])

    await expect(
      carryBotMoveOverOrca({ bot: () => bot, callPeer: peer() }, { botId: 'b1' }, sent)
    ).resolves.toEqual({ bytes: bytes.length })
    expect(await readdir(inbox)).toEqual(['package.orcamove'])
    expect((await readFile(join(inbox, 'package.orcamove'))).equals(bytes)).toBe(true)
    expect(await botMoveInboxReceived(inbox, bytes.length)).toBe(bytes.length)
  })

  it('writes nothing for a piece at another offset, and refuses one past the size', async () => {
    const piece = (offset: number, length: number) => ({
      offset,
      bytes: bytes.subarray(offset, offset + length),
      total: 10
    })
    expect(await receiveBotMoveChunk(inbox, piece(4, 2))).toBe(0)
    expect(await receiveBotMoveChunk(inbox, piece(0, 4))).toBe(4)
    expect(await receiveBotMoveChunk(inbox, piece(0, 4))).toBe(4)
    await expect(receiveBotMoveChunk(inbox, piece(4, 7))).rejects.toThrow('past the package')
    expect(await receiveBotMoveChunk(inbox, piece(4, 6))).toBe(10)
  })

  it('needs a packed package and the old bot', async () => {
    await expect(
      carryBotMoveOverOrca({ bot: () => bot, callPeer: peer() }, { botId: 'b1' }, async () => null)
    ).rejects.toThrow('Pack first')
    await expect(
      carryBotMoveOverOrca(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the carry reads only these fields of a bot.
        { bot: () => ({ ...bot, move: { ...bot.move, role: 'moving' } }) as Bot, callPeer: peer() },
        { botId: 'b1' },
        async () => null
      )
    ).rejects.toThrow('Only the old bot')
  })
})
