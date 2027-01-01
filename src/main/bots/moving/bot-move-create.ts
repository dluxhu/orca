// bots.create's `fromMove`: the new bot another computer's Orca makes here when its owner moves a
// bot. Made with the old record's settings, paused and moving, its first turn the channel discussion.
import type { Bot } from '../../../shared/bot-types'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import type { BotMoveFromParams } from '../../../shared/bots/bot-move-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { runtimeBotChats } from '../chats/bot-chat-session'
import { registerMovingBot } from './bot-move-target'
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
  const { settings } = fromMove
  const bot = await registerMovingBot(
    botMoveTargetDeps(runtime),
    { ...fromMove, sourceDevice: pairedDeviceId, peer: fromMove.sourceName },
    async (move) => {
      const made = await runtime.parts.bots.records.create(params, {
        paused: true,
        move,
        // Its soul and memory come in the package, so first-run setup never runs.
        firstRun: undefined,
        importedFrom: {
          app: 'orca',
          path: fromMove.sourceName,
          agent: fromMove.oldBotId,
          name: fromMove.oldBotName
        }
      })
      if (!settings) {
        return made
      }
      try {
        return await runtime.parts.bots.records.update(made.id, {
          members: settings.members,
          notifications: settings.notifications,
          ...(settings.lookAround ? { lookAround: settings.lookAround } : {}),
          ...(settings.tidyUp ? { tidyUp: settings.tidyUp } : {}),
          ...(settings.itemsStale !== undefined ? { itemsStale: settings.itemsStale } : {})
        })
      } catch (error) {
        await runtime.parts.bots.records
          .delete({ botId: made.id, deleteFolder: true })
          .catch(() => undefined)
        throw error
      }
    }
  )
  void runtimeBotChats(runtime)
    .sendToChat(
      bot.id,
      'owner',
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
