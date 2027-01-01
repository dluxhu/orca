// A full bot export and import, `bots.export.full` and `bots.import.full`, and `bots.import.file` for a
// plain bundle over one request's size. The file stays on this computer, so only its own command and
// windows may ask.
import { open, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { BotPlainExportResult } from '../../../../shared/bots/bot-migration-full'
import {
  BOT_EXPORT_FILE_HEAD_BYTES,
  BOT_EXPORT_FILE_NEEDS_KEY,
  BOT_EXPORT_FILE_TAKES_NO_KEY,
  botExportFileKind,
  openSealedBotBundle,
  sealBotBundle,
  type BotExportFileKind
} from '../../../../shared/bots/bot-export-file'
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

function openSealed(bytes: Buffer, key: string): Buffer {
  try {
    return openSealedBotBundle(bytes, key)
  } catch (error) {
    throw new InvalidArgumentError(error instanceof Error ? error.message : NOT_AN_EXPORT)
  }
}

async function readBundleFile(path: string, key: string | undefined): Promise<unknown> {
  const handle = await openExportFile(path)
  try {
    if ((await handle.stat()).size > MAX_BUNDLE_BYTES) {
      throw new InvalidArgumentError('The bundle is over 32 MiB.')
    }
    const held = await handle.readFile()
    const encrypted = botExportFileKind(held)?.encrypted === true
    if (encrypted !== (key !== undefined)) {
      throw new InvalidArgumentError(
        encrypted ? BOT_EXPORT_FILE_NEEDS_KEY : BOT_EXPORT_FILE_TAKES_NO_KEY
      )
    }
    const bytes = key === undefined ? held : openSealed(held, key)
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

async function exportFileKind(path: string): Promise<BotExportFileKind> {
  const handle = await openExportFile(path)
  try {
    const head = Buffer.alloc(BOT_EXPORT_FILE_HEAD_BYTES)
    await handle.read(head, 0, head.length, 0)
    return botExportFileKind(head) ?? { full: false, encrypted: false }
  } finally {
    await handle.close()
  }
}

export const BOT_MIGRATION_FULL_METHODS = [
  defineMethod({
    name: 'bots.export.file',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotExportFileParams,
    handler: async ({ bot, path, encrypt }, context): Promise<BotPlainExportResult> => {
      requireOwnComputer(context, 'export')
      if (await stat(path).catch(() => null)) {
        throw new InvalidArgumentError(`${path} already exists. Name a new file for the export.`)
      }
      const { bundle } = await PLAIN_EXPORT.handler({ bot }, context)
      const text = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
      const sealed = encrypt ? sealBotBundle(await promisify(gzip)(text)) : null
      await writeFile(path, sealed?.bytes ?? text, { mode: 0o600, flag: 'wx' })
      return {
        path,
        key: sealed?.key ?? null,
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotImportLookParams,
    handler: async ({ path }, context) => {
      requireOwnComputer(context, 'import')
      return exportFileKind(path)
    }
  }),
  defineMethod({
    name: 'bots.import.file',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotImportFileParams,
    handler: async ({ path, key, ...options }, context) => {
      requireOwnComputer(context, 'import')
      const params = PLAIN_IMPORT.params.safeParse({
        ...options,
        bundle: await readBundleFile(path, key)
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
