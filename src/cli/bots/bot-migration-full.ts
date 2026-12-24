// `orca bot export --full` and the import of its file. The key only ever sits in the file the owner
// names: never printed, never an argument.
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { BotFullExportResult, BotFullImportReport } from '../../shared/bots/bot-migration-full'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { readStdin } from '../arguments/flag-or-stdin-payload'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_MIGRATION_HANDLERS } from './bot-migration'

/** A bot with years of chats is read, sealed and checked in one call. */
const FULL_TIMEOUT_MS = 60 * 60 * 1000
/** What a full export starts with (`BOT_MOVE_PACKAGE_MAGIC`). */
const FULL_EXPORT_MAGIC = Buffer.from('ORCAMV1\0', 'latin1')

async function isFullBotExport(path: string): Promise<boolean> {
  // A pipe gives its bytes once, and the plain import still has to read them.
  if (!(await stat(path).catch(() => null))?.isFile()) {
    return false
  }
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) {
    return false
  }
  try {
    const head = Buffer.alloc(FULL_EXPORT_MAGIC.length)
    await handle.read(head, 0, head.length, 0)
    return head.equals(FULL_EXPORT_MAGIC)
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
  keyFile: string
): string {
  const { report } = result
  return [
    `Exported everything of bot "${report.bot.name}" (${report.bot.agent}) to ${result.path}`,
    ...reportLines(report),
    ...(report.secretLines.length > 0
      ? [
          `  ${plural(report.secretLines.length, 'line')} in its home may hold a secret, and the encrypted file carries them:`,
          ...report.secretLines.map((line) => `    - ${line}`)
        ]
      : []),
    `Key: saved in ${keyFile}. Keep it apart from the export. Without it nobody can open the file, and it cannot be recovered.`
  ].join('\n')
}

export function formatFullBotImport(report: BotFullImportReport): string {
  const { bot } = report
  const made = `made on ${report.source} at ${report.exportedAt}`
  return [
    report.dryRun
      ? `Dry run: would import bot "${bot.name}" (${bot.agent}), ${made}`
      : `Imported bot "${bot.name}" (${bot.agent})  id: ${bot.id}  folder: ${bot.folder}  (${made})`,
    ...reportLines(report)
  ].join('\n')
}

async function exportFullBot({ flags, cwd, client, json }: HandlerContext): Promise<void> {
  if (!flags.has('full')) {
    throw new RuntimeClientError('invalid_argument', '--key-file goes with --full.')
  }
  refuseFlags(flags, ['max-file-size'], 'does not go with --full, which carries every file.')
  const bot = getRequiredStringFlag(flags, 'bot')
  const out = resolveCallerFilePath(getRequiredStringFlag(flags, 'out'), cwd)
  const keyFile = resolveCallerFilePath(getRequiredStringFlag(flags, 'key-file'), cwd)
  if (keyFile === out) {
    throw new RuntimeClientError('invalid_argument', '--key-file and --out must be two files.')
  }
  await mkdir(dirname(keyFile), { recursive: true })
  // Made first and only if new, so a key that opens another export is never written over.
  await writeFile(keyFile, '', { flag: 'wx', mode: 0o600 }).catch((error: unknown) => {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error && 'code' in error && error.code === 'EEXIST'
        ? `${keyFile} already exists. Name a new file for the key.`
        : `Can't write ${keyFile}.`
    )
  })
  const response = await client
    .call<BotFullExportResult>(
      'bots.export.full',
      { bot, path: out },
      { timeoutMs: FULL_TIMEOUT_MS }
    )
    .catch(async (error: unknown) => {
      await rm(keyFile, { force: true })
      throw error
    })
  // From here on the key exists only here: nothing below may remove it.
  const { key, ...result } = response.result
  await writeFile(keyFile, `${key}\n`, { mode: 0o600 })
  printResult({ ...response, result: { ...result, keyFile } }, json, () =>
    formatFullBotExport(result, keyFile)
  )
}

async function importFullBot(
  { flags, cwd, client, json }: HandlerContext,
  path: string
): Promise<void> {
  if (!(await isFullBotExport(path))) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--key-file opens a file made with \`orca bot export --full\`, and ${path} is not one.`
    )
  }
  refuseFlags(
    flags,
    ['agent', 'enable-automations', 'no-handoff', 'max-file-size'],
    'does not go with a full export: the bot comes in as it was, with its automations paused.'
  )
  const keyFile = getOptionalStringFlag(flags, 'key-file')
  if (keyFile === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This is a full export, so it needs its key: pass --key-file <file>, or --key-file - to read it from stdin.'
    )
  }
  const key = (
    keyFile === '-'
      ? await readStdin('key')
      : await readFile(resolveCallerFilePath(keyFile, cwd), 'utf8').catch(() => {
          throw new RuntimeClientError('invalid_argument', `Can't read ${keyFile}.`)
        })
  ).trim()
  const name = getOptionalStringFlag(flags, 'name')
  const response = await client.call<{ report: BotFullImportReport }>(
    'bots.import.full',
    {
      path,
      key,
      ...(name !== undefined ? { name } : {}),
      ...(flags.has('dry-run') ? { dryRun: true } : {})
    },
    { timeoutMs: FULL_TIMEOUT_MS }
  )
  printResult(response, json, (value) => formatFullBotImport(value.report))
}

/** The plain commands, but for `--full` and the files it makes. */
export const BOT_MIGRATION_WITH_FULL_HANDLERS: Record<string, CommandHandler> = {
  'bot export': async (context) =>
    context.flags.has('full') || context.flags.has('key-file')
      ? exportFullBot(context)
      : BOT_MIGRATION_HANDLERS['bot export']!(context),
  'bot import': async (context) => {
    const { flags, cwd } = context
    const file = getOptionalStringFlag(flags, 'file')
    if (file === undefined || flags.has('from-orca')) {
      refuseFlags(flags, ['key-file'], 'opens a full export: name its file.')
      return BOT_MIGRATION_HANDLERS['bot import']!(context)
    }
    const path = resolveCallerFilePath(file, cwd)
    return flags.has('key-file') || (await isFullBotExport(path))
      ? importFullBot(context, path)
      : BOT_MIGRATION_HANDLERS['bot import']!(context)
  }
}
