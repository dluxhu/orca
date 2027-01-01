// `orca bot export --full`: everything the bot has, in one file, sealed under a fresh key if its owner
// wants that. The bot itself is only read. Packed as a bot move packs it (`moving/`), with the bot's settings beside.
import { lstat, readdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { ZodError } from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { BotFullExportResult } from '../../shared/bots/bot-migration-full'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isBotBackgroundRun } from './automations/bot-background-run-records'
import { botTurns } from './runs/bot-automation-sessions'
import { botHomeFolder } from './workspaces/bot-home'
import { rewoundCodexThreads } from './bot-migration-full-codex'
import {
  botFullExportRecordEntries,
  botFullExportRowSchemas,
  countBotItemRows
} from './bot-migration-full-record'
import {
  appsToSignIn,
  cappedLines,
  settingsLeftOut,
  toolsToSignIn
} from './bot-migration-full-notes'
import { requireStructuredHost } from './hosts/bot-structured-host'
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

/** What the packed files don't show: links, which a file never carries, and empty folders.
 *  Workspaces are named on their own. */
async function linksAndEmptyFolders(home: string, workspaces: readonly string[]) {
  const links: string[] = []
  const emptyFolders: string[] = []
  const walk = async (relative: string): Promise<void> => {
    const entries = await readdir(join(home, relative), { withFileTypes: true })
    if (entries.length === 0 && relative) {
      emptyFolders.push(relative)
    }
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) {
        links.push(path)
      } else if (entry.isDirectory() && !workspaces.includes(path)) {
        await walk(path)
      }
    }
  }
  await walk('')
  return { links: links.sort(), emptyFolders }
}

const foldedPath = (path: string) => path.normalize('NFC').toLocaleLowerCase('en-US')

/** Entries every supported system can hold, each once as a case-folding volume sees it. */
function portableEntries(
  entries: readonly BotMovePackageEntry[],
  leftOut: string[]
): BotMovePackageEntry[] {
  const seen = new Set<string>()
  const folders = new Set(
    entries.flatMap(({ path }) => {
      const parts = foldedPath(path).split('/')
      return botMovePackageRoleOf(path) === null
        ? []
        : parts.slice(1).map((_part, index) => parts.slice(0, index + 1).join('/'))
    })
  )
  return entries.filter((entry) => {
    const folded = foldedPath(entry.path)
    const taken = seen.has(folded) || folders.has(folded)
    if (botMovePackageRoleOf(entry.path) === null || taken) {
      leftOut.push(
        `File ${entry.path}: ${taken ? 'another file or folder differs only in letter case' : 'its name does not work on every system'}`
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
  encrypt: boolean
  transcripts: Transcripts
  /** Orca's own entries of those chats, and the uploads their messages name. */
  journals: readonly BotMovePackageEntry[]
  automations: readonly { id: string; carried: BotMoveAutomation }[]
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
  outputPath: string,
  encrypt: boolean
): Promise<BotFullExportResult> {
  // The chats are found from the native-chat host's records, so it must be there first.
  await requireStructuredHost(runtime)
  const ownChats = botMoveBotChats(runtime, bot)
  if (ownChats.some((record) => botTurns.running(record.sessionId))) {
    throw new Error(`${bot.name} is in the middle of a turn; try again once it ends.`)
  }
  const transcripts: Transcripts = []
  const rewound = new Set<string>()
  const rewoundThreads = bot.agent === 'codex' ? await rewoundCodexThreads() : new Set<string>()
  for (const chat of await readBotMoveTranscripts(runtime, bot)) {
    if (rewoundThreads.has(chat.providerSessionId.toLowerCase())) {
      rewound.add(chat.sessionId)
    } else {
      transcripts.push(chat)
    }
  }
  const carriedChats = new Set(transcripts.map((chat) => chat.sessionId))
  const all = runtime.parts.host.requireStore().listAutomations?.() ?? []
  const automations = all.map((automation) => ({
    id: automation.id,
    ...botMoveAutomations([automation], bot.id)
  }))
  return packFullBot({
    bot,
    home: botHomeFolder(bot),
    outputPath,
    encrypt,
    transcripts,
    journals: await botMoveChatJournalEntries([...carriedChats]),
    automations: automations.flatMap(({ id, carried }) =>
      carried.map((entry) => ({ id, carried: entry }))
    ),
    lookAround: botMoveLookAround(runtime.parts.bots.lookAround.get(bot.id)),
    items: await runtime.parts.bots.botItems.store().exportMoveRows(bot.id),
    work: await runtime.parts.bots.botWork.moveStore().exportMoveRows(bot.id),
    leftOut: [
      ...ownChats
        .filter(
          (record) =>
            !carriedChats.has(record.sessionId) &&
            !isBotBackgroundRun(runtime.parts.bots.lookAround, record)
        )
        .map(
          (record) =>
            `Chat ${record.conversationName ? `"${record.conversationName}"` : record.sessionId}: ${
              rewound.has(record.sessionId)
                ? "it was rewound, which an export can't carry"
                : record.provider === bot.agent
                  ? 'its conversation was not found, or this agent has no export'
                  : `it is on ${record.provider}, not on the bot's own agent`
            }`
        ),
      ...automations.flatMap(({ eventNames }) =>
        eventNames.map((name) => `Automation "${name}": it runs on events, make it again`)
      ),
      ...all
        .filter((automation) => automation.bot?.botId === bot.id && automation.once)
        .map((automation) => `Wait "${automation.name}"`),
      ...ownChats.flatMap(({ sessionId, conversationName, conversationNameSource }) =>
        carriedChats.has(sessionId) && conversationNameSource === 'user'
          ? [`Chat name "${conversationName}": name the chat again`]
          : []
      ),
      ...settingsLeftOut(bot)
    ]
  })
}

/** Packs everything into `outputPath` and returns the key of an encrypted file, which is kept nowhere. */
export async function packFullBot(input: FullBotExportInput): Promise<BotFullExportResult> {
  const { bot, home, transcripts, items, work } = input
  // Also what stops a key file and an export of one name from becoming the same file.
  if (await lstat(input.outputPath).catch(() => null)) {
    throw new Error(`${input.outputPath} already exists. Name a new file for the export.`)
  }
  const homeFiles = await readBotMoveHome(home)
  const { links, emptyFolders } = await linksAndEmptyFolders(home, homeFiles.workspaces)
  const leftOut = [
    ...homeFiles.workspaces.map((path) => `Workspace ${path}`),
    ...links.map((path) => `Link ${path}`),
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
    signInAgain: cappedLines([...appsToSignIn(bot), ...(await toolsToSignIn(home))]),
    leftOut: cappedLines(leftOut),
    secretLines: cappedLines(homeFiles.secrets.map((line) => line.replace(/^home\//, '')))
  }
  const automations = input.automations.map(({ carried: automation }) => automation)
  const record = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    source: hostname().replace(/\.local$/, '') || 'another computer',
    bot,
    executables: await executablesOf(carried),
    emptyFolders,
    automationIds: input.automations.map(({ id }) => id),
    notes
  }
  const pack = async () =>
    writeBotMovePackage({
      outputPath: input.outputPath,
      open: !input.encrypt,
      moveId: `export-${bot.id}`,
      botName: bot.name,
      rowSchemas: botFullExportRowSchemas(),
      entries: [
        // Parsing them also drops the bot's connector accounts and host ids.
        ...botFullExportRecordEntries({
          record,
          chats,
          automations,
          lookAround: input.lookAround,
          items,
          work
        }),
        ...carried
      ]
    })
  const written = await pack().catch((error: unknown) => {
    throw exportFailure(error, bot.name)
  })
  return {
    path: input.outputPath,
    bytes: written.bytes,
    key: input.encrypt ? written.key : null,
    report: {
      bot: { name: bot.name, agent: bot.agent },
      files: carried.filter((entry) => entry.path.startsWith('home/')).length,
      chats: transcripts.length,
      ...countBotItemRows(items.items),
      workRecords: work.length,
      automations: automations.map((automation) => automation.name),
      ...notes
    }
  }
}

function exportFailure(error: unknown, name: string): unknown {
  if (error instanceof ZodError) {
    const at = error.issues[0]?.path.join('.') ?? ''
    return new Error(`Something ${name} keeps can't go into a file (${at}).`)
  }
  if (!(error instanceof BotMovePackageError)) {
    return error
  }
  if (error.code === 'bot-move-package-changed') {
    return new Error(`A file of ${name} changed while it was read; try again.`)
  }
  return error.code === 'bot-move-package-size-limit'
    ? new Error(`${name} is too big to export: at most 2 GiB and 100,000 files.`)
    : error
}
