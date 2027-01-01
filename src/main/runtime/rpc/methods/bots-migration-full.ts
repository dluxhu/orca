// A full bot export and import, `bots.export.full` and `bots.import.full`, and `bots.import.file` for a
// plain bundle over one request's size. The file stays on this computer, so only its own command and
// windows may ask.
import { open, stat } from 'node:fs/promises'
import {
  BotFullExportParams,
  BotFullImportParams,
  BotImportFileParams
} from '../../../../shared/rpc-contract/bots-migration-full-params'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { BOT_MIGRATION_METHODS, refuseBotChatCaller } from './bots-migration'

function requireOwnComputer(context: RpcContext, command: string): void {
  if (context.pairedDeviceId) {
    throw new InvalidArgumentError(
      `This ${command} uses a file on the computer that has the bot. Run it there.`
    )
  }
  refuseBotChatCaller(
    context,
    `Run \`orca bot ${command}\` from your own terminal, not from a bot chat.`
  )
}

const [, PLAIN_IMPORT] = BOT_MIGRATION_METHODS
/** The most the command reads from a bundle file. */
const MAX_BUNDLE_BYTES = 32 * 1024 * 1024

// One answer for every file that isn't a bundle: never a piece of what it holds.
const NOT_AN_EXPORT = 'This file is not a bot export, or it is damaged.'

async function readBundleFile(path: string): Promise<unknown> {
  // Before the open, which would wait on a pipe.
  if (!(await stat(path).catch(() => null))?.isFile()) {
    throw new InvalidArgumentError(NOT_AN_EXPORT)
  }
  const handle = await open(path, 'r')
  try {
    if ((await handle.stat()).size > MAX_BUNDLE_BYTES) {
      throw new InvalidArgumentError('The bundle is over 32 MiB.')
    }
    return JSON.parse(await handle.readFile('utf8'))
  } catch (error) {
    throw error instanceof InvalidArgumentError ? error : new InvalidArgumentError(NOT_AN_EXPORT)
  } finally {
    await handle.close()
  }
}

export const BOT_MIGRATION_FULL_METHODS = [
  defineMethod({
    name: 'bots.import.file',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotImportFileParams,
    handler: async ({ path, ...options }, context) => {
      requireOwnComputer(context, 'import')
      const params = PLAIN_IMPORT.params.safeParse({
        ...options,
        bundle: await readBundleFile(path)
      })
      if (!params.success) {
        throw new InvalidArgumentError(NOT_AN_EXPORT)
      }
      return PLAIN_IMPORT.handler(params.data, context)
    }
  }),
  defineMethod({
    name: 'bots.export.full',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotFullExportParams,
    handler: async ({ bot: selector, path, encrypt }, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      requireOwnComputer(context, 'export')
      const bots = runtime.parts.bots.records.list()
      const bot =
        bots.find((entry) => entry.id === selector) ??
        bots.find((entry) => entry.name.toLowerCase() === selector.toLowerCase())
      if (!bot) {
        throw new InvalidArgumentError(`No bot named ${selector}.`)
      }
      const { exportFullBot } = await import('../../../bots/bot-migration-full-export')
      return exportFullBot(runtime, bot, path, encrypt)
    }
  }),
  defineMethod({
    name: 'bots.import.full',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotFullImportParams,
    handler: async (input, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      requireOwnComputer(context, 'import')
      const [{ importFullBot }, { botFullImportDeps }] = await Promise.all([
        import('../../../bots/bot-migration-full-import'),
        import('../../../bots/bot-migration-full-import-runtime')
      ])
      const report = await importFullBot(botFullImportDeps(runtime), input)
      if (!report.dryRun) {
        runtime.parts.events.notifyMcpServersChanged()
      }
      return { report }
    }
  })
] as const
