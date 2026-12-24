// `orca bot export --full`: everything the bot has, in one file sealed under a fresh key. The bot
// itself is only read. Packed as a bot move packs it (`moving/`), with the bot's settings beside.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { BotFullExportResult } from '../../shared/bots/bot-migration-full'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botTurns } from './bot-automation-sessions'
import { botHomeFolder } from './bot-home'
import { recordConnectorRequirements } from './bot-migration-export-automations'
import {
  BOT_FULL_EXPORT_RECORD_PATH,
  BotFullExportRecordSchema,
  botFullExportRowSchemas,
  countBotItemRows
} from './bot-migration-full-record'
import { requireStructuredHost } from './bot-structured-host'
import { botToolsPath } from './bot-tools-path'
import { botMoveAutomations, type BotMoveAutomation } from './moving/bot-move-automations'
import { botMoveChatJournalEntries } from './moving/bot-move-chat-journal-runtime'
import type { BotMoveChats } from './moving/bot-move-chats'
import { readBotMoveHome } from './moving/bot-move-home'
import { botMoveLookAround, type BotMoveLookAround } from './moving/bot-move-look-around'
import {
  BotMovePackageError,
  botMovePackageRoleOf,
  writeBotMovePackage,
  type BotMovePackageEntry
} from './moving/bot-move-package'
import type { BotMoveItemRows, BotMoveRow } from './moving/bot-move-rows'
import { botMoveBotChats, readBotMoveTranscripts } from './moving/bot-move-source-chats'

const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')

/** Links in the home, which a file never carries; workspaces are named on their own. */
async function homeLinks(home: string, workspaces: readonly string[]): Promise<string[]> {
  const links: string[] = []
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(join(home, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        links.push(path)
      } else if (entry.isDirectory() && !workspaces.includes(path)) {
        await walk(path)
      }
    }
  }
  await walk('')
  return links.sort()
}

const ToolSignInsSchema = lazyZodSchema(() =>
  z.object({ servers: z.array(z.object({ name: z.string(), credential: z.string().optional() })) })
)

/** Tools whose sign-in or saved headers stay sealed on this computer. */
async function toolsToSignIn(home: string): Promise<string[]> {
  try {
    const { servers } = ToolSignInsSchema.parse(
      JSON.parse(await readFile(botToolsPath(home), 'utf8'))
    )
    return servers.flatMap(({ name, credential }) => (credential ? [`Tool ${name}`] : []))
  } catch {
    // No tools, or a file that doesn't parse: it goes along as it is, without a list here.
    return []
  }
}

function appsToSignIn(bot: Bot): string[] {
  const connectors: Parameters<typeof recordConnectorRequirements>[1] = []
  recordConnectorRequirements(bot, connectors)
  const names: Record<string, string> = {
    slack: 'Slack',
    linear: 'Linear',
    github: 'GitHub',
    discord: 'Discord',
    google: 'Google'
  }
  return [
    ...connectors.map((entry) => names[entry.target] ?? entry.target),
    ...(bot.telegramBots?.length ? ['Telegram'] : []),
    ...(bot.larkApps?.length ? ['Feishu/Lark'] : [])
  ]
}

/** Entries every supported system can hold, each once as a case-folding volume sees it. */
function portableEntries(
  entries: readonly BotMovePackageEntry[],
  leftOut: string[]
): BotMovePackageEntry[] {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    const folded = entry.path.normalize('NFC').toLocaleLowerCase('en-US')
    if (botMovePackageRoleOf(entry.path) === null || seen.has(folded)) {
      leftOut.push(
        `File ${entry.path}: ${seen.has(folded) ? 'another file differs only in letter case' : 'its name does not work on every system'}`
      )
      return false
    }
    seen.add(folded)
    return true
  })
}

async function executablesOf(entries: readonly BotMovePackageEntry[]): Promise<string[]> {
  const found: string[] = []
  for (const { path, sourcePath } of entries) {
    if (sourcePath && path.startsWith('home/') && (await lstat(sourcePath)).mode & 0o100) {
      found.push(path.slice('home/'.length))
    }
  }
  return found
}

type Transcripts = Awaited<ReturnType<typeof readBotMoveTranscripts>>

export type FullBotExportInput = {
  bot: Bot
  home: string
  outputPath: string
  transcripts: Transcripts
  /** Orca's own entries of those chats, and the uploads their messages name. */
  journals: readonly BotMovePackageEntry[]
  automations: readonly BotMoveAutomation[]
  lookAround: BotMoveLookAround
  items: BotMoveItemRows
  work: readonly BotMoveRow[]
  /** What the caller already knows does not come along. */
  leftOut: readonly string[]
}

/** Reads the bot from this runtime and packs it into `outputPath`. */
export async function exportFullBot(
  runtime: OrcaRuntimeService,
  bot: Bot,
  outputPath: string
): Promise<BotFullExportResult> {
  // The chats are found from the native-chat host's records, so it must be there first.
  await requireStructuredHost(runtime)
  const ownChats = botMoveBotChats(runtime, bot)
  if (ownChats.some((record) => botTurns.running(record.sessionId))) {
    throw new Error(`${bot.name} is in the middle of a turn; try again once it ends.`)
  }
  const transcripts = await readBotMoveTranscripts(runtime, bot)
  const carriedChats = new Set(transcripts.map((chat) => chat.sessionId))
  const all = runtime.requireStore().listAutomations?.() ?? []
  const automations = botMoveAutomations(all, bot.id)
  return packFullBot({
    bot,
    home: botHomeFolder(bot),
    outputPath,
    transcripts,
    journals: await botMoveChatJournalEntries([...carriedChats]),
    automations: automations.carried,
    lookAround: botMoveLookAround(runtime.lookAround.get(bot.id)),
    items: await runtime.botItems.store().exportMoveRows(bot.id),
    work: await runtime.botWork.moveStore().exportMoveRows(bot.id),
    leftOut: [
      ...ownChats
        .filter((record) => !carriedChats.has(record.sessionId))
        .map(
          (record) =>
            `Chat ${record.conversationName ? `"${record.conversationName}"` : record.sessionId}: ${
              record.provider === bot.agent
                ? 'its conversation was not found, or this agent has no export'
                : `it is on ${record.provider}, not on the bot's own agent`
            }`
        ),
      ...automations.eventNames.map(
        (name) => `Automation "${name}": it runs on events, make it again`
      ),
      ...all
        .filter((automation) => automation.bot?.botId === bot.id && automation.once)
        .map((automation) => `Wait "${automation.name}"`),
      ...(bot.skillProjects?.length ? [`Linked skill projects (${bot.skillProjects.length})`] : [])
    ]
  })
}

/** Seals everything into `outputPath` and returns the key that opens it, which is kept nowhere. */
export async function packFullBot(input: FullBotExportInput): Promise<BotFullExportResult> {
  const { bot, home, transcripts, items, work } = input
  const homeFiles = await readBotMoveHome(home)
  const leftOut = [
    ...homeFiles.workspaces.map((path) => `Workspace ${path}`),
    ...(await homeLinks(home, homeFiles.workspaces)).map((path) => `Link ${path}`),
    ...input.leftOut
  ]
  const chats: BotMoveChats = {
    oldHome: home,
    chats: transcripts.map(({ files: _files, ...chat }) => ({
      ...chat,
      home: chat.sessionId === bot.chatSessionId
    }))
  }
  const homePaths = new Set(homeFiles.entries.map((entry) => entry.path))
  const carried = portableEntries(
    [
      ...homeFiles.entries,
      ...transcripts.flatMap((chat) => chat.files),
      // An upload an import before already put in the home is in it once.
      ...input.journals.filter((entry) => !homePaths.has(entry.path))
    ],
    leftOut
  )
  const notes = {
    signInAgain: [...appsToSignIn(bot), ...(await toolsToSignIn(home))],
    leftOut,
    secretLines: homeFiles.secrets.map((line) => line.replace(/^home\//, ''))
  }
  // Parsed on the way out, which drops the bot's connector accounts and host ids.
  const record = BotFullExportRecordSchema.parse({
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    source: hostname().replace(/\.local$/, '') || 'another computer',
    bot,
    executables: await executablesOf(carried),
    notes
  })
  const written = await writeBotMovePackage({
    outputPath: input.outputPath,
    moveId: `export-${bot.id}`,
    botName: bot.name,
    rowSchemas: botFullExportRowSchemas(),
    entries: [
      { path: BOT_FULL_EXPORT_RECORD_PATH, bytes: json(record) },
      { path: 'record/chats.json', bytes: json(chats) },
      { path: 'record/automations.json', bytes: json(input.automations) },
      { path: 'record/look-around.json', bytes: json(input.lookAround) },
      { path: 'rows/items.json', bytes: json(items) },
      { path: 'rows/work.json', bytes: json(work) },
      ...carried
    ]
  }).catch((error: unknown) => {
    throw error instanceof BotMovePackageError ? exportFailure(error, bot.name) : error
  })
  return {
    path: input.outputPath,
    bytes: written.bytes,
    key: written.key,
    report: {
      bot: { name: bot.name, agent: bot.agent },
      files: carried.filter((entry) => entry.path.startsWith('home/')).length,
      chats: transcripts.length,
      ...countBotItemRows(items.items),
      workRecords: work.length,
      automations: input.automations.map((automation) => automation.name),
      ...notes
    }
  }
}

function exportFailure(error: BotMovePackageError, name: string): Error {
  if (error.code === 'bot-move-package-changed') {
    return new Error(`A file of ${name} changed while it was read; try again.`)
  }
  return error.code === 'bot-move-package-size-limit'
    ? new Error(`${name} is too big to export: at most 2 GiB and 100,000 files.`)
    : error
}
