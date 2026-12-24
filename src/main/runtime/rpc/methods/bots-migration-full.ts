// A full bot export and import, `bots.export.full` and `bots.import.full`, and `bots.import.file` for a
// plain bundle over one request's size. The file stays on this computer, so only its own command and
// windows may ask.
import { open, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { BotPlainExportResult } from '../../../../shared/bots/bot-migration-full'
import { BOT_MOVE_PACKAGE_MAGIC } from '../../../bots/moving/bot-move-package'
import {
  BotFullExportParams,
  BotFullImportParams,
  BotExportFileParams,
  BotImportFileParams,
  BotImportLookParams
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

const [PLAIN_EXPORT, PLAIN_IMPORT] = BOT_MIGRATION_METHODS
/** The most the command reads from a bundle file. */
const MAX_BUNDLE_BYTES = 32 * 1024 * 1024

// One answer for every file that isn't a bundle: never a piece of what it holds.
const NOT_AN_EXPORT = 'This file is not a bot export, or it is damaged.'

async function openExportFile(path: string): Promise<FileHandle> {
  // Before the open, which would wait on a pipe.
  if (!(await stat(path).catch(() => null))?.isFile()) {
    throw new InvalidArgumentError(NOT_AN_EXPORT)
  }
  return open(path, 'r')
}

async function readBundleFile(path: string): Promise<unknown> {
  const handle = await openExportFile(path)
  try {
    if ((await handle.stat()).size > MAX_BUNDLE_BYTES) {
      throw new InvalidArgumentError('The bundle is over 32 MiB.')
    }
    const bytes = await handle.readFile()
    const packed = bytes[0] === 0x1f && bytes[1] === 0x8b
    const text = packed
      ? await promisify(gunzip)(bytes, { maxOutputLength: MAX_BUNDLE_BYTES })
      : bytes
    return JSON.parse(text.toString('utf8'))
  } catch (error) {
    throw error instanceof InvalidArgumentError ? error : new InvalidArgumentError(NOT_AN_EXPORT)
  } finally {
    await handle.close()
  }
}

async function isFullExport(path: string): Promise<boolean> {
  const handle = await openExportFile(path)
  try {
    const head = Buffer.alloc(BOT_MOVE_PACKAGE_MAGIC.length)
    await handle.read(head, 0, head.length, 0)
    return head.equals(BOT_MOVE_PACKAGE_MAGIC)
  } finally {
    await handle.close()
  }
}

export const BOT_MIGRATION_FULL_METHODS = [
  defineMethod({
    name: 'bots.export.file',
    permission: 'workspace',
    share: 'not-shared',
    params: BotExportFileParams,
    handler: async ({ bot, path }, context): Promise<BotPlainExportResult> => {
      requireOwnComputer(context, 'export')
      if (await stat(path).catch(() => null)) {
        throw new InvalidArgumentError(`${path} already exists. Name a new file for the export.`)
      }
      const { bundle } = await PLAIN_EXPORT.handler({ bot }, context)
      await writeFile(path, `${JSON.stringify(bundle, null, 2)}\n`, {
        mode: 0o600,
        flag: 'wx'
      })
      return {
        path,
        files: bundle.files.length,
        openItems: bundle.openItems.length,
        automations: bundle.automations.length,
        signInAgain: bundle.secretsRequired.map(
          ({ target, names }) => `${target}: ${names.join(', ')}`
        ),
        leftOut: bundle.exportWarnings.map(({ name, reason }) => `${name}: ${reason}`)
      }
    }
  }),
  defineMethod({
    name: 'bots.import.look',
    permission: 'workspace',
    share: 'not-shared',
    params: BotImportLookParams,
    handler: async ({ path }, context) => {
      requireOwnComputer(context, 'import')
      return { full: await isFullExport(path) }
    }
  }),
  defineMethod({
    name: 'bots.import.file',
    permission: 'workspace',
    share: 'not-shared',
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
