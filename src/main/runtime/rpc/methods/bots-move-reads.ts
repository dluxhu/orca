// What the bot's Move section in Settings reads: the computers it can move to, a move's preview (the
// same words its Move card shows), and where a move under way stands on both sides.
import { join } from 'node:path'
import * as z from 'zod'
import type { Bot } from '../../../../shared/bot-types'
import { BotMoveRead } from '../../../../shared/bots/bot-move-params'
import type {
  BotMovePreview,
  BotMoveServer,
  BotMoveStatus
} from '../../../../shared/bots/bot-move-view'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  botMoveFolder,
  botMoveSourceDeps,
  estimateBotMoveBytes,
  readBotMoveFacts
} from '../../../bots/moving/bot-move-source-runtime'
import { botMoveInbox } from '../../../bots/moving/bot-move-target-runtime'
import { botMoveChecklist, botMoveProposalText } from '../../../bots/moving/bot-move-texts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'

const PEER_READ_TIMEOUT_MS = 5_000
const PeerState = lazyZodSchema(() => z.object({ step: z.string() }))

function requireBot(runtime: OrcaRuntimeService, botId: string): Bot {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('That bot is gone.')
  }
  return bot
}

/** The card's words and what blocks a move now; refuses a computer this one isn't paired to. */
export async function botMoveProposal(
  runtime: OrcaRuntimeService,
  bot: Bot,
  to: string
): Promise<BotMovePreview & { serverName: string; bytes: number }> {
  if (bot.move) {
    throw new InvalidArgumentError(`${bot.name} is already in a move.`)
  }
  const server = await runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(to)
    .catch(() => {
      throw new InvalidArgumentError(`${to} isn’t a computer this one is paired to.`)
    })
  const blockers = await botMoveSourceDeps(runtime).notReady(bot, { proposing: true })
  const checklist = botMoveChecklist(await readBotMoveFacts(runtime, bot), server.name)
  const bytes = await estimateBotMoveBytes(runtime, bot)
  return {
    serverName: server.name,
    bytes,
    blockers,
    text: botMoveProposalText(bot.name, server.name, bytes, checklist)
  }
}

/** The new bot's side as its computer answers now; null when it can't be read. */
export async function botMovePeerStep(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<string | null> {
  const move = bot.move
  if (move?.role !== 'old') {
    return null
  }
  try {
    const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(move.peer)
    const answer = await runtime.parts.orchestration.callOrchestrationWorkerServer(
      server.environmentId,
      'bots.move.peer',
      { action: 'state', moveId: move.id },
      PEER_READ_TIMEOUT_MS
    )
    return PeerState.safeParse(answer).data?.step ?? null
  } catch {
    return null
  }
}

async function botMoveStatus(runtime: OrcaRuntimeService, bot: Bot): Promise<BotMoveStatus> {
  const move = bot.move
  if (!move) {
    return { moving: false }
  }
  return {
    moving: true,
    role: move.role,
    peer: move.peer,
    peerBot: move.peerBot,
    step: move.step ?? null,
    peerStep: await botMovePeerStep(runtime, bot),
    channel: move.channel ?? null,
    packed: move.packedAt !== undefined,
    kept: move.keep === true,
    folder: move.role === 'old' ? join(botMoveFolder(move.id), 'outbox') : botMoveInbox(move.id)
  }
}

export const BOT_MOVE_READ_METHOD = defineMethod({
  name: 'bots.move.read',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotMoveRead,
  handler: async (params, { runtime }) => {
    runtime.parts.bots.records.assertEnabled()
    switch (params.what) {
      case 'servers': {
        const servers = await runtime.parts.orchestration
          .listOrchestrationWorkerServers()
          .catch(() => [])
        return {
          // By name, as `--on` and the move's messages name it, unless another server shares it.
          servers: servers.map((server): BotMoveServer => ({
            to:
              servers.filter((other) => other.name === server.name).length === 1
                ? server.name
                : server.environmentId,
            name: server.name
          }))
        }
      }
      case 'preview': {
        const {
          serverName: _name,
          bytes: _bytes,
          ...preview
        } = await botMoveProposal(runtime, requireBot(runtime, params.botId), params.to)
        return preview
      }
      case 'status':
        return await botMoveStatus(runtime, requireBot(runtime, params.botId))
    }
  }
})
