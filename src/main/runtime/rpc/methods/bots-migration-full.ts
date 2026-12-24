// A full bot export and import: `bots.export.full` and `bots.import.full`. The file stays on this
// computer, so only its own command and windows may ask.
import {
  BotFullExportParams,
  BotFullImportParams
} from '../../../../shared/rpc-contract/bots-migration-full-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { refuseBotChatCaller } from './bots-migration'

function requireOwnComputer(context: RpcContext, command: string): void {
  if (context.pairedDeviceId) {
    throw new InvalidArgumentError(
      `A full ${command} reads and writes files on the computer that has the bot. Run it there.`
    )
  }
  refuseBotChatCaller(
    context,
    `Run \`orca bot ${command}\` from your own terminal, not from a bot chat.`
  )
}

export const BOT_MIGRATION_FULL_METHODS = [
  defineMethod({
    name: 'bots.export.full',
    permission: 'workspace',
    share: 'not-shared',
    params: BotFullExportParams,
    handler: async ({ bot: selector, path }, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      requireOwnComputer(context, 'export')
      const bots = runtime.bots.list()
      const bot =
        bots.find((entry) => entry.id === selector) ??
        bots.find((entry) => entry.name.toLowerCase() === selector.toLowerCase())
      if (!bot) {
        throw new InvalidArgumentError(`No bot named ${selector}.`)
      }
      const { exportFullBot } = await import('../../../bots/bot-migration-full-export')
      return exportFullBot(runtime, bot, path)
    }
  }),
  defineMethod({
    name: 'bots.import.full',
    permission: 'workspace',
    share: 'not-shared',
    params: BotFullImportParams,
    handler: async (input, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      requireOwnComputer(context, 'import')
      const [{ importFullBot }, { botFullImportDeps }] = await Promise.all([
        import('../../../bots/bot-migration-full-import'),
        import('../../../bots/bot-migration-full-import-runtime')
      ])
      const report = await importFullBot(botFullImportDeps(runtime), input)
      if (!report.dryRun) {
        runtime.notifyMcpServersChanged?.()
      }
      return { report }
    }
  })
] as const
