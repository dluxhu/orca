// Moving a bot to a paired computer. Anyone's CLI proposes (`orca bot move`); the owner presses Move
// on the card in the bot's chat, and confirms the channel on the new bot's card; the bots' own steps
// run from their chats; the old computer's Orca reaches the new one with `bots.move.peer`.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../../../shared/bot-types'
import { nextBotMove } from '../../../../shared/bots/bot-move'
import {
  BotMoveHistory,
  BotMoveOwnerAction,
  BotMovePeer,
  BotMovePropose,
  BotMoveStep
} from '../../../../shared/bots/bot-move-params'
import { botMoveCardBody, type BotMoveCard } from '../../../../shared/bots/bot-move-card'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { refuseBotGroupRoomCard } from '../../../bots/groups/bot-group-session-access'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { runtimeBotChats } from '../../../bots/chats/bot-chat-session'
import { cancelBotMove, packBotMove, startBotMove } from '../../../bots/moving/bot-move-flow'
import {
  answerBotMovePeer,
  confirmBotMoveChannel,
  unpackBotMove
} from '../../../bots/moving/bot-move-target'
import {
  botMoveFolder,
  botMoveSourceDeps,
  botMoveSourceName
} from '../../../bots/moving/bot-move-source-runtime'
import { botMoveInbox, botMoveTargetDeps } from '../../../bots/moving/bot-move-target-runtime'
import { botMoveOldTurn } from '../../../bots/moving/bot-move-texts'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { forgetSentPackage, readSentPackage } from '../../../bots/moving/bot-move-sent-package'
import {
  packBotMoveHistory,
  repairBotMoveHistory,
  undoBotMoveHistory
} from '../../../bots/moving/bot-move-history'
import { carryBotMoveOverOrca } from '../../../bots/moving/bot-move-orca-carry'
import { BOT_MOVE_READ_METHOD, botMovePeerStep, botMoveProposal } from './bots-move-reads'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { ownerOnly } from './bots/access/caller-gates'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

function namedBot(
  runtime: OrcaRuntimeService,
  name: string | undefined,
  callerSessionId?: string
): Bot {
  const bots = runtime.parts.bots.records.list()
  const key = name?.trim().toLowerCase()
  const bot = key
    ? bots.find((entry) => entry.id === name || entry.name.toLowerCase() === key)
    : callerSessionId
      ? botOfSession(runtime.parts.bots.records, callerSessionId)
      : null
  if (!bot) {
    throw new InvalidArgumentError(
      key ? `There is no bot named ${name} on this computer.` : 'Name the bot to move.'
    )
  }
  return bot
}

/** The bot whose own chat ran the command; a paired device's session id names nothing here. */
function callingBot(context: RpcContext, callerSessionId: string): Bot {
  const bot =
    context.pairedDeviceId === undefined
      ? botOfSession(context.runtime.parts.bots.records, callerSessionId)
      : null
  if (!bot) {
    throw new InvalidArgumentError("Run this from a bot's chat.")
  }
  return bot
}

async function writeCard(sessionId: string, card: BotMoveCard): Promise<void> {
  refuseBotGroupRoomCard(sessionId)
  const host = getStructuredAgentSessionHost()
  const destination = await host?.captureAgentStartDestination(sessionId)
  if (!host || !destination) {
    throw new InvalidArgumentError('That chat isn’t open in Orca.')
  }
  await host.appendAgentStart(
    destination,
    { body: botMoveCardBody(card), messageId: `bot-move:${randomUUID()}` },
    Date.now()
  )
}

function tell(runtime: OrcaRuntimeService, botId: string, text: string): void {
  void runtimeBotChats(runtime)
    .sendToChat(botId, 'owner', text, 'card-answer')
    .catch((error: unknown) => console.warn('[bots] a move turn wasn’t delivered:', error))
}

export const BOT_MOVE_METHODS = [
  BOT_MOVE_READ_METHOD,
  defineMethod({
    name: 'bots.move.propose',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMovePropose,
    handler: async ({ bot: name, callerSessionId, to }, { runtime }) => {
      runtime.parts.bots.records.assertEnabled()
      const bot = namedBot(runtime, name, callerSessionId)
      const proposal = await botMoveProposal(runtime, bot, to)
      if (proposal.blockers.length > 0) {
        throw new InvalidArgumentError(proposal.blockers.join(' '))
      }
      const card: BotMoveCard = {
        kind: 'move',
        botId: bot.id,
        botName: bot.name,
        to,
        toName: proposal.serverName,
        bytes: proposal.bytes,
        text: proposal.text
      }
      await runtimeBotChats(runtime).withChat(bot.id, 'owner', (sessionId) =>
        writeCard(sessionId, card)
      )
      return {
        message: `Your owner sees a card in ${bot.name}'s chat to confirm moving it to ${proposal.serverName}. Nothing changes until they press Move.`
      }
    }
  }),
  defineMethod({
    name: 'bots.move.owner',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveOwnerAction,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      ownerOnly(context, 'Only your owner moves a bot, on the card in its chat.')
      switch (params.action) {
        case 'start': {
          const started = await startBotMove(botMoveSourceDeps(runtime), {
            botId: params.botId,
            server: params.to,
            sourceName: botMoveSourceName()
          })
          tell(
            runtime,
            started.bot.id,
            botMoveOldTurn({
              oldName: started.bot.name,
              name: started.bot.move?.peerBot ?? '',
              target: params.to
            })
          )
          return { bot: started.bot }
        }
        case 'cancel':
          return { bot: await cancelBotMove(botMoveSourceDeps(runtime), params) }
        case 'confirm-channel': {
          const bot = await confirmBotMoveChannel(botMoveTargetDeps(runtime), params)
          tell(
            runtime,
            bot.id,
            `Your owner confirmed the channel: ${params.channel}. Tell ${bot.move?.peerBot ?? 'the old bot'} so it packs and carries the package.`
          )
          return { bot }
        }
        case 'pack':
          return await packBotMove(botMoveSourceDeps(runtime), params)
        case 'carry':
          return await carryBotMoveOverOrca(botMoveSourceDeps(runtime), params, readSentPackage)
        case 'unpack':
          return { bot: await unpackBotMove(botMoveTargetDeps(runtime), params) }
        case 'keep-old': {
          const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
          // Cleanup first, and only once the new bot is unpacked (until then its package may still be
          // on the way): a failed cleanup leaves Keep to press again.
          if (bot?.move?.role !== 'old') {
            throw new InvalidArgumentError('That bot isn’t an old bot from a move.')
          }
          if ((await botMovePeerStep(runtime, bot)) !== 'done') {
            throw new InvalidArgumentError(
              `Can’t confirm the new bot runs on ${bot.move.peer} yet, so its package stays here. Try again once it does.`
            )
          }
          await forgetSentPackage(bot.move.id)
          return {
            bot: await runtime.parts.bots.records.update(params.botId, (current) => ({
              move: nextBotMove(current.move, { kind: 'keep' }) ?? null
            }))
          }
        }
      }
    }
  }),
  defineMethod({
    name: 'bots.move.step',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveStep,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      const bot = callingBot(context, params.callerSessionId)
      const move = bot.move
      if (!move) {
        throw new InvalidArgumentError(`${bot.name} isn’t moving.`)
      }
      switch (params.step) {
        case 'status':
          return {
            role: move.role,
            step: move.step ?? null,
            peer: move.peer,
            peerBot: move.peerBot,
            channel: move.channel ?? null,
            ...(move.role === 'old'
              ? { outbox: `${botMoveFolder(move.id)}/outbox` }
              : { inbox: botMoveInbox(move.id) })
          }
        case 'propose-channel':
          if (move.role !== 'moving' || move.step !== 'channel') {
            throw new InvalidArgumentError(
              'Only the new bot proposes a channel, once, before its package.'
            )
          }
          await writeCard(params.callerSessionId, {
            kind: 'channel',
            botId: bot.id,
            botName: bot.name,
            channel: params.channel,
            reason: params.reason,
            ready: params.ready ?? [],
            setup: params.setup ?? [],
            text: [
              `Carry ${bot.name} by ${params.channel}: ${params.reason}`,
              ...(params.ready?.length ? [`Also ready: ${params.ready.join(', ')}.`] : []),
              ...(params.setup?.length ? [`Needs setup: ${params.setup.join(', ')}.`] : []),
              'Or copy the file yourself.'
            ].join('\n')
          })
          return {
            message:
              'Your owner sees the proposal as a card in this chat. End your turn and wait for their answer.'
          }
        case 'pack':
          return await packBotMove(botMoveSourceDeps(runtime), { botId: bot.id })
        case 'carry':
          return await carryBotMoveOverOrca(
            botMoveSourceDeps(runtime),
            { botId: bot.id },
            readSentPackage
          )
        case 'unpack': {
          const started = await unpackBotMove(botMoveTargetDeps(runtime), { botId: bot.id })
          return { started: started.id }
        }
      }
    }
  }),
  defineMethod({
    name: 'bots.move.history',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveHistory,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      // It reads and writes files on this computer by path.
      if (context.pairedDeviceId !== undefined) {
        throw new InvalidArgumentError('Run this on the computer the bot is on.')
      }
      const bot = namedBot(runtime, params.bot)
      switch (params.action) {
        case 'pack':
          return await packBotMoveHistory(runtime, bot)
        case 'check':
        case 'apply':
          return await repairBotMoveHistory(runtime, bot, { ...params, mode: params.action })
        case 'undo':
          return await undoBotMoveHistory(runtime, bot)
      }
    }
  }),
  defineMethod({
    name: 'bots.move.peer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMovePeer,
    handler: async (params, context) => {
      context.runtime.parts.bots.records.assertEnabled()
      // Only the old computer's Orca, over its pairing: never an agent, never this computer's own CLI.
      if (!context.pairedDeviceId || isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Only the computer that started a move changes it.')
      }
      return await answerBotMovePeer(
        botMoveTargetDeps(context.runtime),
        params,
        context.pairedDeviceId
      )
    }
  })
] as const
