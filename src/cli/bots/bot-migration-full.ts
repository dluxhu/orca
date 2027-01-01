// `orca bot export --full`, `--key-file` for either copy, and the import of their files. The key only
// ever sits in the file the owner names: never printed, never an argument.
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  BOT_EXPORT_FILE_HEAD_BYTES,
  BOT_EXPORT_FILE_NEEDS_KEY,
  BOT_EXPORT_FILE_TAKES_NO_KEY,
  botExportFileKind,
  openSealedBotBundle,
  sealBotBundle,
  type BotExportFileKind
} from '../../shared/bots/bot-export-file'
import type { BotMigrationBundleV1 } from '../../shared/bots/bot-migration-bundle'
import type { BotFullExportResult, BotFullImportReport } from '../../shared/bots/bot-migration-full'
import { errorMessage } from '../../shared/errors/error-message'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { readStdin } from '../arguments/flag-or-stdin-payload'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  BOT_MIGRATION_HANDLERS,
  createBotMigrationHandlers,
  encodeMigrationBundleBytes
} from './bot-migration'
import {
  decodeMigrationBundleBytes,
  MAX_BUNDLE_BYTES,
  printableReport,
  withKeyLine
} from './bot-migration-files'

/** A bot with years of chats is read, sealed and checked in one call. */
const FULL_TIMEOUT_MS = 60 * 60 * 1000

/** Null for the plain bundle, for what is no bot export at all, and for a pipe: that gives its bytes
 *  once, and the plain import still has to read them. */
async function exportFileKind(path: string, named: string): Promise<BotExportFileKind | null> {
  const unreadable = (): never => {
    throw new RuntimeClientError('invalid_argument', `Can't read ${named}.`)
  }
  const info = await stat(path).catch(unreadable)
  if (!info.isFile()) {
    return null
  }
  const handle = await open(path, 'r').catch(unreadable)
  try {
    const head = Buffer.alloc(BOT_EXPORT_FILE_HEAD_BYTES)
    await handle.read(head, 0, head.length, 0)
    const kind = botExportFileKind(head)
    // Before it is read and opened whole.
    if (kind && !kind.full && info.size > MAX_BUNDLE_BYTES) {
      throw new RuntimeClientError('invalid_argument', `${named} is over 32 MiB.`)
    }
    return kind
  } finally {
    await handle.close()
  }
}

function refuseFlags(flags: HandlerContext['flags'], names: readonly string[], why: string): void {
  const given = names.find((name) => flags.has(name))
  if (given) {
    throw new RuntimeClientError('invalid_argument', `--${given} ${why}`)
  }
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`
}

function reportLines(
  report: Omit<BotFullImportReport, 'bot'> | BotFullExportResult['report']
): string[] {
  const list = (title: string, lines: readonly string[]) =>
    lines.length > 0 ? [`  ${title}`, ...lines.map((line) => `    - ${line}`)] : []
  return [
    `  Files: ${report.files}`,
    `  Chats: ${report.chats}`,
    `  Items: ${report.openItems} open, ${report.closedItems} closed`,
    `  Work records: ${report.workRecords}`,
    `  Automations: ${report.automations.length}${report.automations.length > 0 ? ` (${report.automations.join(', ')}) [paused after import]` : ''}`,
    ...list('Sign in again on the new Orca:', report.signInAgain),
    ...list('Not carried over:', report.leftOut)
  ]
}

export function formatFullBotExport(
  result: Omit<BotFullExportResult, 'key'>,
  keyFile: string | undefined
): string {
  const { report } = result
  const text = [
    `Exported everything of bot "${report.bot.name}" (${report.bot.agent}) to ${result.path}`,
    ...reportLines(report),
    ...(report.secretLines.length > 0
      ? [
          `  ${plural(report.secretLines.length, 'line')} in its home may hold a secret, and the file carries them:`,
          ...report.secretLines.map((line) => `    - ${line}`)
        ]
      : []),
    ...(keyFile
      ? []
      : [
          'This file is not encrypted: anyone who has it can read all chats and files, which can hold secrets. --key-file <file> encrypts it.'
        ])
  ].join('\n')
  return withKeyLine(printableReport(text), keyFile)
}

export function formatFullBotImport(report: BotFullImportReport): string {
  const { bot } = report
  const made = `made on ${report.source} at ${report.exportedAt}`
  const text = [
    report.dryRun
      ? `Dry run: would import bot "${bot.name}" (${bot.agent}), ${made}`
      : `Imported bot "${bot.name}" (${bot.agent})  id: ${bot.id}  folder: ${bot.folder}  (${made})`,
    ...reportLines(report)
  ].join('\n')
  return printableReport(text)
}

/** The key file `--key-file` names, made first and only if new: a key that opens another export is
 *  never written over, and a refused one refuses the export. */
async function newKeyFile({ flags, cwd }: HandlerContext, out: string): Promise<string> {
  const keyFile = resolveCallerFilePath(getRequiredStringFlag(flags, 'key-file'), cwd)
  if (keyFile === out) {
    throw new RuntimeClientError('invalid_argument', '--key-file and --out must be two files.')
  }
  await mkdir(dirname(keyFile), { recursive: true })
  await writeFile(keyFile, '', { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error && 'code' in error && error.code === 'EEXIST'
        ? `${keyFile} already exists. Name a new file for the key.`
        : `Can't write ${keyFile}.`
    )
  })
  return keyFile
}

async function exportFullBot(context: HandlerContext): Promise<void> {
  const { flags, cwd, client, json } = context
  refuseFlags(flags, ['max-file-size'], 'does not go with --full, which carries every file.')
  const bot = getRequiredStringFlag(flags, 'bot')
  const out = resolveCallerFilePath(getRequiredStringFlag(flags, 'out'), cwd)
  const keyFile = flags.has('key-file') ? await newKeyFile(context, out) : undefined
  const response = await client
    .call<BotFullExportResult>(
      'bots.export.full',
      { bot, path: out, encrypt: keyFile !== undefined },
      { timeoutMs: FULL_TIMEOUT_MS }
    )
    .catch(async (error: unknown) => {
      if (keyFile) {
        await rm(keyFile, { force: true })
      }
      throw error
    })
  // From here on the key exists only here: nothing below may remove it.
  const { key, ...result } = response.result
  if (keyFile && key) {
    await writeFile(keyFile, `${key}\n`, { mode: 0o600 })
  }
  printResult({ ...response, result: { ...result, ...(keyFile ? { keyFile } : {}) } }, json, () =>
    formatFullBotExport(result, keyFile)
  )
}

async function exportSealedBasics(context: HandlerContext): Promise<void> {
  const out = resolveCallerFilePath(getRequiredStringFlag(context.flags, 'out'), context.cwd)
  const keyFile = await newKeyFile(context, out)
  let written = false
  const write = async (path: string, bundle: BotMigrationBundleV1): Promise<string> => {
    const { bytes, key } = sealBotBundle(encodeMigrationBundleBytes(bundle, 'bundle.gz'))
    await writeFile(keyFile, `${key}\n`, { mode: 0o600 })
    // Never over an earlier export: its key would open nothing any more.
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' }).catch((error: unknown) => {
      throw new RuntimeClientError(
        'invalid_argument',
        error instanceof Error && 'code' in error && error.code === 'EEXIST'
          ? `${path} already exists. Name a new file for the export.`
          : `Can't write ${path}.`
      )
    })
    written = true
    return keyFile
  }
  try {
    // The same bundle and options as without a key.
    await createBotMigrationHandlers(undefined, { write })['bot export']!(context)
  } catch (error) {
    if (!written) {
      await rm(keyFile, { force: true })
    }
    throw error
  }
}

/** The key an encrypted file needs, or nothing for one that takes none. */
async function readKeyFor(
  { flags, cwd }: HandlerContext,
  kind: BotExportFileKind | null
): Promise<string | undefined> {
  const keyFile = getOptionalStringFlag(flags, 'key-file')
  if (!kind?.encrypted) {
    if (keyFile !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        kind
          ? `${BOT_EXPORT_FILE_TAKES_NO_KEY} Leave out --key-file.`
          : 'This is not an encrypted bot export, or it is no regular file. If it is an export without a key, leave out --key-file.'
      )
    }
    return undefined
  }
  if (keyFile === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${BOT_EXPORT_FILE_NEEDS_KEY} Pass --key-file <file>, or --key-file - to read it from stdin.`
    )
  }
  const text =
    keyFile === '-'
      ? await readStdin('key')
      : await readFile(resolveCallerFilePath(keyFile, cwd), 'utf8').catch(() => {
          throw new RuntimeClientError('invalid_argument', `Can't read ${keyFile}.`)
        })
  return text.trim()
}

async function importFullBot(
  { flags, client, json }: HandlerContext,
  path: string,
  key: string | undefined
): Promise<void> {
  const name = getOptionalStringFlag(flags, 'name')
  const response = await client.call<{ report: BotFullImportReport }>(
    'bots.import.full',
    {
      path,
      ...(key !== undefined ? { key } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(flags.has('dry-run') ? { dryRun: true } : {})
    },
    { timeoutMs: FULL_TIMEOUT_MS }
  )
  printResult(response, json, (value) => formatFullBotImport(value.report))
}

function openSealed(bytes: Buffer, key: string): Buffer {
  try {
    return openSealedBotBundle(bytes, key)
  } catch (error) {
    throw new RuntimeClientError('invalid_argument', errorMessage(error))
  }
}

/** The plain commands, but for `--full`, `--key-file` and the files they make. */
export const BOT_MIGRATION_WITH_FULL_HANDLERS: Record<string, CommandHandler> = {
  'bot export': async (context) =>
    context.flags.has('full')
      ? exportFullBot(context)
      : context.flags.has('key-file')
        ? exportSealedBasics(context)
        : BOT_MIGRATION_HANDLERS['bot export']!(context),
  'bot import': async (context) => {
    const { flags, cwd } = context
    const file = getOptionalStringFlag(flags, 'file')
    if (file === undefined || flags.has('from-orca')) {
      refuseFlags(flags, ['key-file'], 'opens an encrypted export: name its file.')
      return BOT_MIGRATION_HANDLERS['bot import']!(context)
    }
    const path = resolveCallerFilePath(file, cwd)
    const kind = await exportFileKind(path, file)
    if (kind?.full) {
      refuseFlags(
        flags,
        ['agent', 'enable-automations', 'no-handoff', 'max-file-size'],
        'does not go with a full export: the bot comes in as it was, with its automations paused.'
      )
    }
    const key = await readKeyFor(context, kind)
    if (kind?.full) {
      return importFullBot(context, path, key)
    }
    return key === undefined
      ? BOT_MIGRATION_HANDLERS['bot import']!(context)
      : createBotMigrationHandlers(undefined, {
          decode: (bytes, label) => decodeMigrationBundleBytes(openSealed(bytes, key), label)
        })['bot import']!(context)
  }
}
