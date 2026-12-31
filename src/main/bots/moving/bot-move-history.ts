// Carrying a moved bot's chat records: with the package of a move, and later, for a bot moved before
// packages held them, with `orca bot move pack-history` and `repair-history`.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import * as z from 'zod'
import { errorMessage } from '../../../shared/errors/error-message'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Bot } from '../../../shared/bot-types'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botHomeFolder } from '../bot-home'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import { botMoveBotChats } from './bot-move-source-chats'
import {
  botMoveChatRecordsPath,
  botMovedNote,
  layBotMoveChatRecords,
  readBotMoveChatRecords,
  writeBotMoveChatRecords
} from './bot-move-chat-records-runtime'
import {
  botMoveBackupPath,
  repairBotMoveChat,
  type BotMoveRepairMode,
  type BotMoveRepairResult
} from './bot-move-chat-repair'
import { botMoveRecordsHere, replacementOfRow } from './bot-move-chat-records'
import { BotMoveChatsSchema, type BotMoveChat, type BotMoveChats } from './bot-move-chats'
import { botMoveFolder, botMoveSourceName } from './bot-move-folders'
import { writeBotMovePackage, type BotMovePackageEntry } from './bot-move-package'
import { readBotMovePackage } from './bot-move-package-read'

/** The records files of the bot's chats, written into `folder`. Claude's only: another agent's rows
 *  aren't matched to its transcript on a resume yet, so its chats keep the rebuilt history. */
export async function botMoveChatRecordEntries(
  runtime: OrcaRuntimeService,
  chats: readonly Pick<BotMoveChat, 'sessionId' | 'agent'>[],
  input: { folder: string; home: string; before?: number }
): Promise<BotMovePackageEntry[]> {
  const entries: BotMovePackageEntry[] = []
  const claudes = chats.filter((chat) => chat.agent === 'claude')
  if (claudes.length === 0) {
    return entries
  }
  const host = await requireStructuredHost(runtime)
  await mkdir(input.folder, { recursive: true, mode: 0o700 })
  for (const [index, { sessionId }] of claudes.entries()) {
    const path = join(input.folder, `${index}.jsonl`)
    if (await writeBotMoveChatRecords(host, sessionId, { ...input, path })) {
      entries.push({ path: botMoveChatRecordsPath(sessionId), sourcePath: path })
    }
  }
  return entries
}

/** Shows each adopted chat as it was on the old computer. One whose records are absent, unreadable
 *  or refused keeps the history rebuilt from its transcript, and that history's own note. */
export async function layMovedChatRecords(
  runtime: OrcaRuntimeService,
  carried: BotMoveChats,
  input: {
    staging: string
    newHome: string
    moveId: string
    source: string
    ids: Readonly<Record<string, string>>
    numbers: Readonly<Record<number, number>>
  }
): Promise<void> {
  for (const { sessionId: oldId } of carried.chats) {
    const sessionId = Object.hasOwn(input.ids, oldId) ? input.ids[oldId] : undefined
    if (!sessionId) {
      continue
    }
    try {
      const rows = await readBotMoveChatRecords(
        join(input.staging, ...botMoveChatRecordsPath(oldId).split('/'))
      )
      if (rows) {
        await layBotMoveChatRecords(await requireStructuredHost(runtime), sessionId, [
          ...botMoveRecordsHere(rows, { ...input, oldHome: carried.oldHome, separator: sep }),
          botMovedNote(input.moveId, input.source, Date.now())
        ])
      }
    } catch (error) {
      console.warn('[bots] a moved chat keeps its rebuilt history:', sessionId, error)
    }
  }
}

const HistoryRecordSchema = lazyZodSchema(() =>
  z.object({ botId: z.string().min(1), source: z.string().min(1).max(200) })
)
const HistoryKeySchema = lazyZodSchema(() =>
  z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), key: z.string().min(1).max(200) })
)

/** Packs only the records of an old bot's chats, for the bot it moved to. Reads; changes nothing. */
export async function packBotMoveHistory(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<{ path: string; keyPath: string; bytes: number; chats: number; left: number }> {
  const { move } = bot
  if (move?.role !== 'old' || move.packedAt === undefined) {
    throw new Error(`${bot.name} isn’t an old bot whose package went out.`)
  }
  const oldHome = botHomeFolder(bot)
  const chats = botMoveBotChats(runtime, bot).flatMap((record): BotMoveChat[] => {
    const providerSessionId = record.providerHandleChain.at(-1)?.handle.nativeId
    return record.provider === 'claude' && providerSessionId
      ? [
          {
            sessionId: record.sessionId,
            providerSessionId,
            agent: 'claude',
            home: record.sessionId === bot.chatSessionId
          }
        ]
      : []
  })
  const folder = join(botMoveFolder(move.id), `history-${randomUUID()}`)
  try {
    const records = await botMoveChatRecordEntries(runtime, chats, {
      folder,
      home: oldHome,
      before: move.packedAt
    })
    const packed = chats.filter((chat) =>
      records.some((entry) => entry.path === botMoveChatRecordsPath(chat.sessionId))
    )
    const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')
    const path = join(botMoveFolder(move.id), 'history', 'history.orcamove')
    const written = await writeBotMovePackage({
      outputPath: path,
      moveId: move.id,
      botName: move.peerBot,
      rowSchemas: {},
      entries: [
        {
          path: 'record/history.json',
          bytes: json({ botId: bot.id, source: botMoveSourceName() })
        },
        { path: 'record/chats.json', bytes: json({ oldHome, chats: packed }) },
        ...records
      ]
    })
    const keyPath = `${path}.key`
    await writeFileDurable(
      durableWriteTempPath(keyPath),
      keyPath,
      JSON.stringify({ sha256: written.sha256, key: written.key }),
      0o600
    )
    return {
      path,
      keyPath,
      bytes: written.bytes,
      chats: packed.length,
      left: chats.length - packed.length
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

function backupFolder(): string {
  return botMoveFolder('history-backup')
}

/** Puts packed records in place of the rebuilt part of the bot's chats, chat by chat. */
export async function repairBotMoveHistory(
  runtime: OrcaRuntimeService,
  bot: Bot,
  input: { file: string; keyFile: string; mode: 'check' | 'apply' }
): Promise<{ chats: BotMoveRepairResult[]; absent: number }> {
  if (!isAbsolute(input.file) || !isAbsolute(input.keyFile)) {
    throw new Error('Name both files by their full path.')
  }
  const { sha256, key } = HistoryKeySchema.parse(JSON.parse(await readFile(input.keyFile, 'utf8')))
  const staging = join(botMoveFolder('history-backup'), `open-${randomUUID()}`)
  await mkdir(dirname(staging), { recursive: true, mode: 0o700 })
  try {
    const { moveId } = await readBotMovePackage({
      packagePath: input.file,
      sha256,
      key,
      destinationDirectory: staging,
      rowSchemas: {}
    })
    const read = async (name: string): Promise<unknown> =>
      JSON.parse(await readFile(join(staging, 'record', name), 'utf8'))
    const { botId, source } = HistoryRecordSchema.parse(await read('history.json'))
    const packed = BotMoveChatsSchema.parse(await read('chats.json'))
    const here = botMoveBotChats(runtime, bot)
    const pairs = packed.chats.flatMap((chat) => {
      const record = here.find((entry) =>
        entry.providerHandleChain.some(({ handle }) => handle.nativeId === chat.providerSessionId)
      )
      return record ? [{ chat, sessionId: record.sessionId }] : []
    })
    const ids = Object.fromEntries([
      [botId, bot.id],
      ...pairs.map(({ chat, sessionId }) => [chat.sessionId, sessionId])
    ])
    const host = await requireStructuredHost(runtime)
    const chats: BotMoveRepairResult[] = []
    for (const { chat, sessionId } of pairs) {
      const rows = await readBotMoveChatRecords(
        join(staging, ...botMoveChatRecordsPath(chat.sessionId).split('/'))
      )
      chats.push(
        rows
          ? await repair(host, sessionId, input.mode, [
              ...botMoveRecordsHere(rows, {
                oldHome: packed.oldHome,
                newHome: botHomeFolder(bot),
                separator: sep,
                ids,
                // The move kept no list of the item numbers it changed, so notes keep the old ones.
                numbers: {}
              }),
              botMovedNote(moveId, source, rows.at(-1)!.ts)
            ])
          : { sessionId, outcome: 'refused', reason: 'this Orca can’t read its records' }
      )
    }
    return { chats, absent: packed.chats.length - pairs.length }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** Puts back what a repair replaced, from the copy it made first. */
export async function undoBotMoveHistory(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<{ chats: BotMoveRepairResult[]; absent: number }> {
  const host = await requireStructuredHost(runtime)
  const chats: BotMoveRepairResult[] = []
  let absent = 0
  for (const { sessionId } of botMoveBotChats(runtime, bot)) {
    const rows = await readBotMoveChatRecords(botMoveBackupPath(backupFolder(), sessionId))
    if (rows) {
      chats.push(await repair(host, sessionId, 'undo', rows.map(replacementOfRow)))
    } else {
      absent += 1
    }
  }
  return { chats, absent }
}

/** One chat's failure is its own: the others still get their answer. */
async function repair(
  host: Parameters<typeof repairBotMoveChat>[0],
  sessionId: string,
  mode: BotMoveRepairMode,
  moved: Parameters<typeof repairBotMoveChat>[2]['moved']
): Promise<BotMoveRepairResult> {
  await mkdir(backupFolder(), { recursive: true, mode: 0o700 })
  return await repairBotMoveChat(host, sessionId, {
    mode,
    moved,
    backup: botMoveBackupPath(backupFolder(), sessionId)
  }).catch((error: unknown) => ({
    sessionId,
    outcome: 'refused' as const,
    reason: errorMessage(error)
  }))
}
