// The new bot's side of a move: made paused and moving, a channel the owner confirms, the package
// only the starting computer may hand over, and the unpack after which the new bot works. One step
// at a time per move, so an abandon never runs beside an unpack.
import type { Bot } from '../../../shared/bot-types'
import { type BotMove, BotMoveStateError, nextBotMove } from '../../../shared/bots/bot-move'
import type { BotMoveFromParams, BotMovePeerParams } from '../../../shared/bots/bot-move-params'
import { BotMoveError, type BotMoveBotEdit } from './bot-move-flow'
import type { BotMoveWrittenChat } from './bot-move-chat-publish'

/** What the target keeps about a move outside the bot record: who started it and the package's key. */
export type BotMoveTargetState = {
  moveId: string
  botId: string
  /** The paired device that made the move; only it may send the package or abandon it. */
  sourceDevice: string | null
  oldBotId: string
  oldBotName: string
  sourceName: string
  package?: { sha256: string; key: string; bytes: number }
  /** What an unpack under way has changed so far, saved before each change: one that stopped
   *  (a crash, a lost answer) is taken back exactly before anything else happens to the move. */
  unpacking?: BotMoveUnpacking
  /** Unpacked, not yet started. */
  imported?: true
  /** Cancelled from the old side: the new bot is deleted. */
  abandoned?: true
  done?: true
}

export type BotMoveUnpacking = {
  /** The Home chat before the unpack, put back when it is undone. */
  homeChat: string | null
  /** The package's home files were being copied in: undo puts the home back as made. */
  homeCopied?: boolean
  chats: string[]
  /** Conversations written: the move-named temp always ours, the destination only while it has
   *  the inode recorded here. */
  written: BotMoveWrittenChat[]
  itemUids: string[]
  workIds: string[]
  /** Automations made again, turned off; absent in a record from the first builds. */
  automationIds?: string[]
  /** The carried look-around record was laid in: undo forgets the new bot's. */
  lookAround?: true
}

export const EMPTY_BOT_MOVE_UNPACKING: BotMoveUnpacking = {
  homeChat: null,
  chats: [],
  written: [],
  itemUids: [],
  workIds: []
}

export type BotMoveTargetDeps = {
  bots(): Bot[]
  update(botId: string, edit: (bot: Bot) => BotMoveBotEdit): Promise<Bot>
  delete(botId: string): Promise<void>
  readState(moveId: string): Promise<BotMoveTargetState | null>
  writeState(state: BotMoveTargetState): Promise<void>
  /** Verifies the inbox file and unpacks it into the new bot; throws, leaving the bot as made, on failure. */
  unpack(
    bot: Bot,
    state: BotMoveTargetState & { package: NonNullable<BotMoveTargetState['package']> }
  ): Promise<void>
  /** Takes back everything `unpacking` lists and puts the home back as made; safe to repeat. */
  undoUnpack(bot: Bot, unpacking: BotMoveUnpacking): Promise<void>
  /** The move's carried copy and unpack leftovers off this computer. */
  forgetFiles(moveId: string): Promise<void>
  /** How much of the package the inbox holds, carried over the pairing. */
  inboxReceived(moveId: string, total: number): Promise<number>
  /** Writes one carried piece; answers what the inbox holds after it. */
  receiveChunk(
    moveId: string,
    piece: { offset: number; bytes: Buffer; total: number }
  ): Promise<number>
  /** The new bot's first turn once it runs. */
  started(bot: Bot, state: BotMoveTargetState): Promise<void>
  now(): number
}

const targetQueues = new Map<string, Promise<unknown>>()

function inMoveQueue<T>(moveId: string, work: () => Promise<T>): Promise<T> {
  const run = (targetQueues.get(moveId) ?? Promise.resolve()).then(work, work)
  const settled = run.catch(() => undefined)
  targetQueues.set(moveId, settled)
  void settled.then(() => {
    if (targetQueues.get(moveId) === settled) {
      targetQueues.delete(moveId)
    }
  })
  return run
}

function movingBot(deps: BotMoveTargetDeps, moveId: string): Bot | undefined {
  return deps.bots().find((bot) => bot.move?.id === moveId && bot.move.role === 'moving')
}

/** The new bot for a move, made by `make` already paused and moving, so no request can reach it
 *  before its package is in. A move id this computer already knows is refused: a second create must
 *  never replace the record (and the device) the first one trusts. */
export async function registerMovingBot(
  deps: BotMoveTargetDeps,
  from: BotMoveFromParams & { sourceDevice: string | null; peer: string },
  make: (move: BotMove) => Promise<Bot>
): Promise<Bot> {
  return await inMoveQueue(from.moveId, async () => {
    if (await deps.readState(from.moveId)) {
      throw new BotMoveError('This move is already known on this computer.')
    }
    const move = nextBotMove(undefined, {
      kind: 'created',
      id: from.moveId,
      peer: from.peer,
      peerBot: from.oldBotName,
      at: deps.now()
    })!
    const record: BotMoveTargetState = {
      moveId: from.moveId,
      botId: '',
      sourceDevice: from.sourceDevice,
      oldBotId: from.oldBotId,
      oldBotName: from.oldBotName,
      sourceName: from.sourceName
    }
    // The record first: a bot made after it is always found, and abandoned, through it.
    await deps.writeState(record)
    const bot = await make(move)
    await deps.writeState({ ...record, botId: bot.id })
    return bot
  })
}

/** The owner pressed the channel card's confirm. */
export async function confirmBotMoveChannel(
  deps: BotMoveTargetDeps,
  input: { botId: string; channel: string }
): Promise<Bot> {
  const bot = deps.bots().find((entry) => entry.id === input.botId)
  if (!bot?.move) {
    throw new BotMoveError('That bot isn’t moving here.')
  }
  return await inMoveQueue(bot.move.id, () =>
    deps.update(bot.id, (current) => ({
      move: nextBotMove(current.move, { kind: 'channel-confirmed', channel: input.channel }) ?? null
    }))
  )
}

function assertSource(state: BotMoveTargetState | null, device: string | null): BotMoveTargetState {
  if (!state || state.sourceDevice !== device) {
    throw new BotMoveError('Only the computer that started this move may change it.')
  }
  return state
}

/** What the old side may do to the new bot over the pairing. */
export async function answerBotMovePeer(
  deps: BotMoveTargetDeps,
  params: BotMovePeerParams,
  device: string | null
): Promise<unknown> {
  return await inMoveQueue(params.moveId, async () => {
    const state = await deps.readState(params.moveId)
    switch (params.action) {
      case 'state': {
        assertSource(state, device)
        const bot = movingBot(deps, params.moveId)
        return { step: bot?.move?.step ?? (state?.done ? 'done' : 'gone') }
      }
      case 'package': {
        const known = assertSource(state, device)
        const bot = movingBot(deps, params.moveId)
        // Unpacked or abandoned: no key is ever stored again for this move.
        if (!bot || known.done || known.abandoned) {
          throw new BotMoveError('The new bot is gone or already unpacked.')
        }
        await deps.writeState({
          ...known,
          package: { sha256: params.sha256, key: params.key, bytes: params.bytes }
        })
        if (bot.move?.step !== 'package') {
          await deps.update(bot.id, (current) => ({
            move: nextBotMove(current.move, { kind: 'package-offered' }) ?? null
          }))
        }
        return { ok: true }
      }
      case 'received':
      case 'chunk': {
        const known = assertSource(state, device)
        // The key comes first (the pack's offer): a piece for no offered package has no size to fill.
        if (!known.package || known.done || known.abandoned || !movingBot(deps, params.moveId)) {
          throw new BotMoveError('The new bot isn’t waiting for a package.')
        }
        const total = known.package.bytes
        return {
          received:
            params.action === 'received'
              ? await deps.inboxReceived(params.moveId, total)
              : await deps.receiveChunk(params.moveId, {
                  offset: params.offset,
                  bytes: Buffer.from(params.data, 'base64'),
                  total
                })
        }
      }
      case 'abandon': {
        const bot = movingBot(deps, params.moveId)
        // A moving bot without its record is never deleted on an unchecked word.
        if (!state) {
          if (bot) {
            throw new BotMoveError(
              'This move’s record is missing here; delete the new bot by hand.'
            )
          }
          return { abandoned: true }
        }
        assertSource(state, device)
        // Imported is as good as running: the next unpack only starts it.
        if (state.done || state.imported) {
          return { abandoned: false }
        }
        if (bot) {
          // Rows a stopped unpack wrote aren't the bot's folder: take them back before it goes.
          if (state.unpacking) {
            await deps.undoUnpack(bot, state.unpacking)
          }
          await deps.delete(bot.id)
        }
        // The key and any carried copy go with it; the record stays so the move id is never reused.
        const { package: _key, unpacking: _undo, ...kept } = state
        await deps.writeState({ ...kept, abandoned: true })
        await deps.forgetFiles(params.moveId)
        return { abandoned: true }
      }
    }
  })
}

/** The new bot's own `orca bot move unpack`, or its owner's: verify, unpack, start. A failure leaves
 *  it moving, as made, so the package can be carried again. */
export async function unpackBotMove(
  deps: BotMoveTargetDeps,
  input: { botId: string }
): Promise<Bot> {
  const bot = deps.bots().find((entry) => entry.id === input.botId)
  if (bot?.move?.role !== 'moving') {
    throw new BotMoveError('That bot isn’t moving here.')
  }
  const moveId = bot.move.id
  return await inMoveQueue(moveId, async () => {
    const current = movingBot(deps, moveId)
    const state = await deps.readState(moveId)
    if (!current || !state) {
      throw new BotMoveError('The move was cancelled.')
    }
    // Done but not started (the start failed): only the start is left to do.
    if (!state.done) {
      if (current.move?.step !== 'package' || !state.package) {
        throw new BotMoveStateError('The old bot hasn’t sent its package yet.')
      }
      if (!state.imported) {
        // An unpack that stopped partway is taken back first, then this one starts clean.
        if (state.unpacking) {
          await deps.undoUnpack(current, state.unpacking)
          await deps.writeState({ ...state, unpacking: undefined })
        }
        await deps.unpack(current, { ...state, unpacking: undefined, package: state.package })
      }
      // The key goes with the package: nothing can open the carried file any more. Recorded before
      // the start, so a start that fails is retried without importing again.
      const { package: _opened, imported: _imported, unpacking: _undo, ...kept } = state
      await deps.writeState({ ...kept, done: true })
    }
    const started = await deps.update(current.id, (latest) => ({
      paused: false,
      move: nextBotMove(latest.move, { kind: 'unpacked' }) ?? null
    }))
    await deps.started(started, state)
    return started
  })
}
