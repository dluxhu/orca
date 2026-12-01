// The new bot's side of a move: made paused and moving, a channel the owner confirms, the package
// only the starting computer may hand over, and the unpack after which the new bot works. One step
// at a time per move, so an abandon never runs beside an unpack.
import type { Bot } from '../../../shared/bot-types'
import { BotMoveStateError, nextBotMove } from '../../../shared/bots/bot-move'
import type { BotMoveFromParams, BotMovePeerParams } from '../../../shared/bots/bot-move-params'
import { BotMoveError, type BotMoveBotEdit } from './bot-move-flow'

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
  /** Its rows were being written when this was saved: a retry can't tell how far they got. */
  importing?: true
  /** Unpacked, not yet started. */
  imported?: true
  done?: true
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

/** The new bot, just made by bots.create: paused and moving until its package is unpacked. */
export async function markNewBotMoving(
  deps: BotMoveTargetDeps,
  bot: Bot,
  from: BotMoveFromParams & { sourceDevice: string | null; peer: string }
): Promise<Bot> {
  await deps.writeState({
    moveId: from.moveId,
    botId: bot.id,
    sourceDevice: from.sourceDevice,
    oldBotId: from.oldBotId,
    oldBotName: from.oldBotName,
    sourceName: from.sourceName
  })
  return await deps.update(bot.id, (current) => ({
    paused: true,
    move: nextBotMove(current.move, {
      kind: 'created',
      id: from.moveId,
      peer: from.peer,
      peerBot: from.oldBotName,
      at: deps.now()
    })
  }))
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
        if (!bot) {
          throw new BotMoveError('The new bot is gone.')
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
        if (state.done || state.imported || state.importing) {
          return { abandoned: false }
        }
        if (bot) {
          await deps.delete(bot.id)
        }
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
    if (current.move?.step !== 'package' || !state.package) {
      throw new BotMoveStateError('The old bot hasn’t sent its package yet.')
    }
    if (state.importing && !state.imported) {
      throw new BotMoveError(
        'An earlier unpack stopped while writing its items, so unpacking again could repeat them. Check the bot’s items, then delete it and start the move again, or finish by hand.'
      )
    }
    // Imported once: a retry after a failed start only starts the bot, never imports again.
    if (!state.imported) {
      await deps.unpack(current, { ...state, package: state.package })
      await deps.writeState({ ...state, importing: undefined, imported: true })
    }
    const started = await deps.update(current.id, (latest) => ({
      paused: false,
      move: nextBotMove(latest.move, { kind: 'unpacked' }) ?? null
    }))
    // The key goes with the package: nothing can open the carried file any more.
    const { package: _opened, imported: _done, ...kept } = state
    await deps.writeState({ ...kept, done: true })
    await deps.started(started, state)
    return started
  })
}

/** The rows' import, marked before it starts so an import whose end is never recorded is never
 *  repeated. The mark is taken back only when every write is known to have rolled back: a lost
 *  answer from the store may hide one that landed. */
export async function importBotMoveRowsOnce<T>(input: {
  state: BotMoveTargetState
  writeState: (state: BotMoveTargetState) => Promise<void>
  importWork: () => Promise<void>
  importItems: () => Promise<T>
  dropWork: () => Promise<void>
  rolledBack: (error: unknown) => boolean
}): Promise<T> {
  await input.writeState({ ...input.state, importing: true })
  try {
    await input.importWork()
  } catch (error) {
    if (input.rolledBack(error)) {
      await input.writeState(input.state)
    }
    throw error
  }
  try {
    return await input.importItems()
  } catch (error) {
    if (input.rolledBack(error)) {
      await input.dropWork()
      await input.writeState(input.state)
    }
    throw error
  }
}
