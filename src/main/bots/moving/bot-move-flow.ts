// The order a move's steps run in on each computer, so the bot never works on both: the new bot is
// made (paused, moving) before the old one is renamed and paused; the new bot takes work only after
// a package the old side sent once it was paused; the old bot goes back to work only once the new
// bot is gone. Everything a computer does is behind the deps, so a test can run both sides.
import * as z from 'zod'
import { isSettableBotAvatar } from '../../../shared/bot-avatar'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Bot } from '../../../shared/bot-types'
import { BOT_NAME_MAX_LENGTH } from '../../../shared/bot-types'
import { type BotMove, nextBotMove, oldBotName } from '../../../shared/bots/bot-move'
import type { BotMovePeerParams, BotMoveFromParams } from '../../../shared/bots/bot-move-params'

export type BotMoveBotEdit = Partial<Pick<Bot, 'name' | 'paused'>> & { move?: BotMove | null }

export type BotMoveSourceDeps = {
  bot(botId: string): Bot | undefined
  /** Saves the edit on the bot as it is now; `move: null` clears it. */
  update(botId: string, edit: (bot: Bot) => BotMoveBotEdit): Promise<Bot>
  /** A method on the paired server `server`; throws when it can't be reached or refuses. */
  callPeer(server: string, method: string, params: unknown): Promise<unknown>
  /** What can't move now, each in one sentence: a running turn, a running worker, unpushed work.
   *  `proposing`: a turn may be running (the bot may be proposing its own move); Move checks again. */
  notReady(bot: Bot, options?: { proposing?: true }): Promise<string[]>
  /** Takes the mail waiting for the bot out of its chats, kept for the package; gives it back. */
  holdMail(bot: Bot, moveId: string): Promise<void>
  releaseMail(bot: Bot, moveId: string): Promise<void>
  /** Lets the new bot ask the old one through the pairing without a card each time. */
  allowPeerAsks(bot: Bot, server: string): Promise<void>
  /** The sent package and its key off this computer, once the move ended. */
  forgetPackage(moveId: string): Promise<void>
  /** Takes that allowance back, when the move is cancelled. */
  disallowPeerAsks(bot: Bot, server: string): Promise<void>
  /** Packs the old bot into its outbox; a package already sent is offered again as it was, so a
   *  copy on its way still opens. */
  pack(
    bot: Bot,
    moveId: string
  ): Promise<{ path: string; sha256: string; key: string; bytes: number }>
  newId(): string
  now(): number
}

export class BotMoveError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotMoveError'
  }
}

function requireBot(deps: Pick<BotMoveSourceDeps, 'bot'>, botId: string): Bot {
  const bot = deps.bot(botId)
  if (!bot) {
    throw new BotMoveError('That bot is gone.')
  }
  return bot
}

async function startBotMoveNow(
  deps: BotMoveSourceDeps,
  input: { botId: string; server: string; sourceName: string }
): Promise<{ bot: Bot; newBotId: string; moveId: string }> {
  const bot = requireBot(deps, input.botId)
  if (bot.move) {
    throw new BotMoveError(`${bot.name} is already in a move.`)
  }
  const moveId = deps.newId()
  const oldName = oldBotName(bot.name, BOT_NAME_MAX_LENGTH)
  const fromMove: BotMoveFromParams = {
    moveId,
    sourceName: input.sourceName,
    oldBotName: oldName,
    oldBotId: bot.id,
    settings: {
      members: bot.members,
      notifications: bot.notifications,
      ...(bot.lookAround ? { lookAround: bot.lookAround } : {}),
      ...(bot.tidyUp ? { tidyUp: bot.tidyUp } : {}),
      ...(bot.itemsStale !== undefined ? { itemsStale: bot.itemsStale } : {})
    }
  }
  const abandon = () =>
    deps
      .callPeer(input.server, 'bots.move.peer', {
        action: 'abandon',
        moveId
      } satisfies BotMovePeerParams)
      .catch(() => undefined)
  // Paused first, then checked: a turn can't start between the check and the pause. Neither bot
  // works until the new one is unpacked.
  const old = await deps.update(bot.id, (current) => ({
    name: oldName,
    paused: true,
    move: nextBotMove(current.move, {
      kind: 'start',
      id: moveId,
      peer: input.server,
      peerBot: bot.name,
      name: current.name,
      paused: current.paused,
      at: deps.now()
    })
  }))
  try {
    const blockers = await deps.notReady({ ...old, name: bot.name })
    if (blockers.length > 0) {
      throw new BotMoveError(blockers.join(' '))
    }
    const newBotId = createdBotId(
      await deps.callPeer(input.server, 'bots.create', { ...botMoveCreateSettings(bot), fromMove })
    )
    await deps.holdMail(old, moveId)
    await deps.allowPeerAsks(old, input.server)
    return { bot: old, newBotId, moveId }
  } catch (error) {
    // A lost answer may still have made the new bot: the move id finds it there, and it never ran.
    await abandon()
    await restoreOldBot(deps, bot.id, moveId).catch(() => undefined)
    throw error
  }
}

// One step at a time per bot on this side: a forced cancel never runs beside a pack.
const sourceQueues = new Map<string, Promise<unknown>>()

function inBotQueue<T>(botId: string, work: () => Promise<T>): Promise<T> {
  const run = (sourceQueues.get(botId) ?? Promise.resolve()).then(work, work)
  const settled = run.catch(() => undefined)
  sourceQueues.set(botId, settled)
  void settled.then(() => {
    if (sourceQueues.get(botId) === settled) {
      sourceQueues.delete(botId)
    }
  })
  return run
}

/** Step 1 on the source: the old bot paused as `<name> (old)`, then the new bot on `server`. */
export function startBotMove(
  deps: BotMoveSourceDeps,
  input: { botId: string; server: string; sourceName: string }
): Promise<{ bot: Bot; newBotId: string; moveId: string }> {
  return inBotQueue(input.botId, () => startBotMoveNow(deps, input))
}

export function cancelBotMove(
  deps: BotMoveSourceDeps,
  input: { botId: string; force?: boolean }
): Promise<Bot> {
  return inBotQueue(input.botId, () => cancelBotMoveNow(deps, input))
}

export function packBotMove(
  deps: BotMoveSourceDeps,
  input: { botId: string }
): Promise<{ path: string; bytes: number }> {
  return inBotQueue(input.botId, () => packBotMoveNow(deps, input))
}

const CreatedAnswer = lazyZodSchema(() => z.object({ bot: z.object({ id: z.string().min(1) }) }))
const AbandonAnswer = lazyZodSchema(() => z.object({ abandoned: z.boolean() }))
const StateAnswer = lazyZodSchema(() => z.object({ step: z.string() }))

function createdBotId(answer: unknown): string {
  const parsed = CreatedAnswer.safeParse(answer)
  if (!parsed.success) {
    throw new BotMoveError('The other computer didn’t make the new bot.')
  }
  return parsed.data.bot.id
}

/** What the new bot is made with: the settings its record carries, applied by bots.create. */
export function botMoveCreateSettings(bot: Bot) {
  return {
    name: bot.name,
    agent: bot.agent,
    ...(bot.launch ? { launch: bot.launch } : {}),
    ...(bot.permissionMode ? { permissionMode: bot.permissionMode } : {}),
    // An uploaded picture travels in the home and is set once the package is in.
    ...(isSettableBotAvatar(bot.avatar) ? { avatar: bot.avatar } : {}),
    ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
    ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {})
  }
}

async function restoreOldBot(deps: BotMoveSourceDeps, botId: string, moveId: string): Promise<Bot> {
  const bot = requireBot(deps, botId)
  if (bot.move?.id !== moveId || bot.move.role !== 'old') {
    return bot
  }
  const before = bot.move.before
  // Mail, the new bot's allowance and the package first, while the move is still recorded: a failure
  // here leaves Cancel to press again.
  await deps.releaseMail(bot, moveId)
  await deps.disallowPeerAsks(bot, bot.move.peer)
  // The new bot is gone by now (or never got a package): its package and key go too.
  await deps.forgetPackage(moveId)
  const restore = (withName: boolean) =>
    deps.update(botId, (current) => ({
      ...(before ? { paused: before.paused, ...(withName ? { name: before.name } : {}) } : {}),
      move: nextBotMove(current.move, { kind: 'cancelled' }) ?? null
    }))
  // Another bot took the old name meanwhile: it works again under the name it has, never stuck.
  const restored = await restore(true).catch((error: unknown) => {
    if (error instanceof Error && error.message === 'bot_name_taken') {
      return restore(false)
    }
    throw error
  })
  return restored
}

/** Cancel: the new bot is deleted on the other computer first, and only then does the old bot get its
 *  name back and go back to work. Refused once the new bot runs there: that is a move back. `force`
 *  is for a target that is gone for good, and only before a package went out. */
async function cancelBotMoveNow(
  deps: BotMoveSourceDeps,
  input: { botId: string; force?: boolean }
): Promise<Bot> {
  const bot = requireBot(deps, input.botId)
  const move = bot.move
  if (move?.role !== 'old') {
    throw new BotMoveError(`${bot.name} isn’t moving away.`)
  }
  // Once a package went out, only the new computer can prove the new bot won't start from it.
  if (input.force && move.packedAt !== undefined) {
    throw new BotMoveError(
      `${move.before?.name ?? bot.name}'s package already went to ${move.peer}, so only ${move.peer} can cancel the move now. Try again once it is back.`
    )
  }
  if (!input.force) {
    const answer = await deps
      .callPeer(move.peer, 'bots.move.peer', {
        action: 'abandon',
        moveId: move.id
      } satisfies BotMovePeerParams)
      .catch(() => {
        throw new BotMoveError(
          `Can’t reach ${move.peer} to delete the new bot, so ${move.before?.name ?? bot.name} stays as it is. Try again once ${move.peer} is back.`
        )
      })
    if (!isAbandoned(answer)) {
      throw new BotMoveError(
        `The new bot already runs on ${move.peer}. To bring it back, move it from there to this computer.`
      )
    }
  }
  return await restoreOldBot(deps, bot.id, move.id)
}

function isAbandoned(answer: unknown): boolean {
  return AbandonAnswer.safeParse(answer).data?.abandoned === true
}

/** Packs the old bot once the owner confirmed a channel on the new bot's side, and hands the key and
 *  hash to the new bot's computer. Returns the outbox file for the bots to carry. */
async function packBotMoveNow(
  deps: BotMoveSourceDeps,
  input: { botId: string }
): Promise<{ path: string; bytes: number }> {
  const bot = requireBot(deps, input.botId)
  const move = bot.move
  if (move?.role !== 'old') {
    throw new BotMoveError(`${bot.name} isn’t moving away.`)
  }
  const state = await deps.callPeer(move.peer, 'bots.move.peer', {
    action: 'state',
    moveId: move.id
  } satisfies BotMovePeerParams)
  const step = StateAnswer.safeParse(state).data?.step
  if (step === 'channel') {
    throw new BotMoveError('The owner hasn’t confirmed a channel on the new bot’s side yet.')
  }
  if (step !== 'carry' && step !== 'package') {
    throw new BotMoveError(`The new bot on ${move.peer} isn’t waiting for a package.`)
  }
  const packed = await deps.pack(bot, move.id)
  // Recorded before the offer: once it may have reached the target, a forced cancel is refused.
  await deps.update(bot.id, (current) => ({
    move: nextBotMove(current.move, { kind: 'packed', at: deps.now() }) ?? null
  }))
  await deps.callPeer(move.peer, 'bots.move.peer', {
    action: 'package',
    moveId: move.id,
    sha256: packed.sha256,
    key: packed.key,
    bytes: packed.bytes
  } satisfies BotMovePeerParams)
  return { path: packed.path, bytes: packed.bytes }
}
