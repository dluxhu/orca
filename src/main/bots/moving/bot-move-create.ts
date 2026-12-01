// bots.create's `fromMove`: the new bot another computer's Orca makes here when its owner moves a
// bot. Made with the old record's settings, paused and moving, its first turn the channel discussion.
import type { Bot } from '../../../shared/bot-types'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import type { BotMoveFromParams } from '../../../shared/bots/bot-move-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { runtimeBotChats } from '../bot-chat-session'
import { markNewBotMoving } from './bot-move-target'
import { botMoveInbox, botMoveTargetDeps } from './bot-move-target-runtime'
import { botMoveNewTurn } from './bot-move-texts'

export async function createMovingBot(
  runtime: OrcaRuntimeService,
  { fromMove, ...params }: BotCreateParams & { fromMove: BotMoveFromParams },
  pairedDeviceId: string | undefined
): Promise<Bot> {
  // The device is who may send the package or abandon the move later; this computer's own windows
  // never start a move here.
  if (!pairedDeviceId) {
    throw new InvalidArgumentError('A moving bot is made by the computer it moves from.')
  }
  const made = await runtime.bots.create(params)
  const { settings } = fromMove
  await runtime.bots.update(made.id, {
    ...(settings
      ? {
          members: settings.members,
          notifications: settings.notifications,
          ...(settings.itemsStale !== undefined ? { itemsStale: settings.itemsStale } : {})
        }
      : {}),
    importedFrom: {
      app: 'orca',
      path: fromMove.sourceName,
      agent: fromMove.oldBotId,
      name: fromMove.oldBotName
    }
  })
  // Its soul and memory come in the package, so first-run setup never runs.
  await runtime.bots.endFirstRun(made.id)
  const bot = await markNewBotMoving(
    botMoveTargetDeps(runtime),
    runtime.bots.list().find((entry) => entry.id === made.id) ?? made,
    { ...fromMove, sourceDevice: pairedDeviceId, peer: fromMove.sourceName }
  )
  void runtimeBotChats(runtime)
    .sendToChat(
      bot.id,
      botMoveNewTurn({
        name: bot.name,
        oldName: fromMove.oldBotName,
        source: fromMove.sourceName,
        inbox: botMoveInbox(fromMove.moveId)
      }),
      'bot-created'
    )
    .catch((error: unknown) => console.warn('[bots] the moving bot’s first turn failed:', error))
  return bot
}
