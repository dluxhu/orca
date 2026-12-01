// The new computer's side of a move, on this runtime: the move's record beside the profile (with the
// package's key, never on the bot record, which clients read), the inbox the package is carried
// into, and the unpack that lays the old bot's home, chats and rows under the new bot.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copyPath } from '../../../shared/copy-path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BotMoveRecordSchema, BotMoveStateSchema } from './bot-move-target-schemas'
import type { Bot } from '../../../shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { claudeProjectsHostDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from '../bot-home'
import { closeBotSession, runtimeBotChats, startBotSession } from '../bot-chat-session'
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import { BOT_AVATAR_FILE } from '../../../shared/bot-avatar'
import {
  EMPTY_BOT_MOVE_UNPACKING,
  type BotMoveTargetDeps,
  type BotMoveTargetState,
  type BotMoveUnpacking
} from './bot-move-target'
import { botMoveNewRowIds } from './bot-move-row-ids'
import { readBotMovePackage } from './bot-move-package-read'
import { BotMovePackageError } from './bot-move-package'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  BotMoveChatsSchema,
  botMoveChatDestination,
  botMoveGrokSessionPath,
  botMoveTranscriptPath,
  rehomeClaudeTranscript,
  rehomeGrokSession,
  reserveBotMoveChat
} from './bot-move-chats'
import { resolveGrokSessionsDir } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { BOT_MOVE_GENERATED_HOME_FILES } from './bot-move-home'
import { BotMoveHeldMailSchema, botMoveFolder, botMoveRowSchemas } from './bot-move-source-runtime'
import { botMoveStartedTurn } from './bot-move-texts'

/** Rows as a package carries them, read back on the new computer. */
export const BotMoveRowsSchema = lazyZodSchema(() => z.array(z.record(z.string(), z.unknown())))
export const BotMoveItemRowsSchema = lazyZodSchema(() =>
  z.object({ items: BotMoveRowsSchema, links: BotMoveRowsSchema, events: BotMoveRowsSchema })
)

/** The new bot's note on its move: renumbered items, what to update, the mail held for it. */
export const BOT_MOVE_NOTE_FILE = 'MOVED.md'

export function botMoveInbox(moveId: string): string {
  return join(botMoveFolder(moveId), 'inbox')
}

function statePath(moveId: string): string {
  return join(botMoveFolder(moveId), 'state.json')
}

/** Replaced whole or not at all: a crash mid-write keeps the last complete record and undo list. */
async function writeMoveState(state: BotMoveTargetState): Promise<void> {
  await mkdir(botMoveInbox(state.moveId), { recursive: true, mode: 0o700 })
  const path = statePath(state.moveId)
  await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(state), 0o600)
}

/** The one file carried into the inbox; a stray partial copy or two files is the bots' to sort out. */
async function inboxPackage(moveId: string): Promise<string> {
  const inbox = botMoveInbox(moveId)
  const names = (await readdir(inbox).catch(() => [])).filter((name) => !name.startsWith('.'))
  if (names.length !== 1) {
    throw new Error(
      names.length === 0
        ? `No package in ${inbox} yet: fetch it there first.`
        : `Put exactly one package file in ${inbox}; it holds ${names.length}.`
    )
  }
  return join(inbox, names[0]!)
}

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(await readFile(path, 'utf8')))
}

/** Back to the home as bots.create made it: the move's files out, the starter files back. */
async function resetHome(bot: Bot, home: string): Promise<void> {
  for (const name of await readdir(home).catch(() => [])) {
    if (!BOT_MOVE_GENERATED_HOME_FILES.has(name)) {
      await rm(join(home, name), { recursive: true, force: true })
    }
  }
  await writeBotHome(localBotHomeFilesystem, home, bot)
}

/** Takes back what an unpack did, in the order it did it backwards; each step is safe to repeat. */
async function undoUnpack(
  runtime: OrcaRuntimeService,
  bot: Bot,
  done: BotMoveUnpacking
): Promise<void> {
  if (done.homeChat) {
    await runtime.bots.setChatSession(bot.id, done.homeChat)
  }
  if (done.itemUids.length > 0) {
    await runtime.botItems.store().dropMoveRows(done.itemUids)
  }
  if (done.workIds.length > 0) {
    await runtime.botWork.moveStore().dropMoveRows(done.workIds)
  }
  for (const sessionId of done.chats) {
    await closeBotSession(runtime, sessionId).catch(() => undefined)
  }
  for (const path of done.transcripts) {
    await rm(path, { recursive: true, force: true })
  }
  for (const path of done.reserving ?? []) {
    await removeIfEmpty(path)
  }
  await resetHome(
    runtime.bots.list().find((entry) => entry.id === bot.id) ?? bot,
    botHomeFolder(bot)
  )
}

/** An empty file or folder this move may have made; anything with content is someone else's. */
async function removeIfEmpty(path: string): Promise<void> {
  const info = await stat(path).catch(() => null)
  const empty = info?.isDirectory()
    ? (await readdir(path).catch(() => ['?'])).length === 0
    : info?.isFile() && info.size === 0
  if (empty) {
    await rm(path, { recursive: true, force: true })
  }
}

/** Unpack folders a stopped unpack left (they hold the opened package): never kept. */
async function forgetUnpackLeftovers(moveId: string): Promise<void> {
  for (const name of await readdir(botMoveFolder(moveId)).catch(() => [])) {
    if (name.startsWith('unpack-')) {
      await rm(join(botMoveFolder(moveId), name), { recursive: true, force: true })
    }
  }
}

async function unpack(
  runtime: OrcaRuntimeService,
  bot: Bot,
  state: BotMoveTargetState & { package: NonNullable<BotMoveTargetState['package']> }
): Promise<void> {
  await forgetUnpackLeftovers(state.moveId)
  const packagePath = await inboxPackage(state.moveId)
  const staging = join(botMoveFolder(state.moveId), `unpack-${randomUUID()}`)
  try {
    await readBotMovePackage({
      packagePath,
      sha256: state.package.sha256,
      key: state.package.key,
      destinationDirectory: staging,
      rowSchemas: botMoveRowSchemas()
    })
  } catch (error) {
    // A package that fails its check is no use: the bots carry it again. A local failure (a full
    // disk) keeps it, to unpack again once that is fixed.
    if (error instanceof BotMovePackageError) {
      await rm(packagePath, { force: true })
    }
    throw error
  }
  const home = botHomeFolder(bot)
  // Saved before each change, so a crash or a lost answer leaves an exact list to take back.
  const done: BotMoveUnpacking = { ...EMPTY_BOT_MOVE_UNPACKING, homeChat: bot.chatSessionId }
  const record = async (change: Partial<BotMoveUnpacking>) => {
    Object.assign(done, change)
    await writeMoveState({ ...state, unpacking: done })
  }
  try {
    // Every record is read and checked before anything here changes.
    const moveRecord = await readJson(join(staging, 'record', 'move.json'), BotMoveRecordSchema)
    const carried = await readJson(join(staging, 'record', 'chats.json'), BotMoveChatsSchema)
    const held = await readJson(join(staging, 'mail', 'held.json'), BotMoveHeldMailSchema)
    const work = await readJson(join(staging, 'rows', 'work.json'), BotMoveRowsSchema)
    const items = await readJson(join(staging, 'rows', 'items.json'), BotMoveItemRowsSchema)
    await record({ homeCopied: true })
    await copyPath(join(staging, 'home'), home, { recursive: true, force: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      }
    )
    const ids: Record<string, string> = { [moveRecord.botId]: bot.id }
    let homeChat: string | null = null
    const roots = {
      claudeProjects: claudeProjectsHostDirs()[0]!,
      grokSessions: resolveGrokSessionsDir()
    }
    // A chat on another agent than the bot's can't be adopted as the bot's: it starts fresh.
    for (const chat of carried.chats.filter((entry) => entry.agent === bot.agent)) {
      const destination = botMoveChatDestination(chat, home, roots)
      if (!destination) {
        continue
      }
      // Made empty first; only once it is ours does the undo list name it as ours.
      await record({ reserving: [...(done.reserving ?? []), destination] })
      await reserveBotMoveChat(chat.agent, destination)
      await record({ transcripts: [...done.transcripts, destination] })
      const from = (path: string) => join(staging, ...path.split('/'))
      await (chat.agent === 'claude'
        ? rehomeClaudeTranscript({
            sourcePath: from(botMoveTranscriptPath(chat)),
            destinationPath: destination,
            oldHome: carried.oldHome,
            newHome: home,
            reserved: true
          })
        : rehomeGrokSession({
            sourceFolder: from(botMoveGrokSessionPath(chat)),
            destination,
            oldHome: carried.oldHome,
            newHome: home,
            reserved: true
          }))
      const sessionId = randomUUID()
      await record({ chats: [...done.chats, sessionId] })
      await startBotSession(runtime, bot, {
        sessionId,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        resumeFrom: { providerSessionId: chat.providerSessionId }
      })
      ids[chat.sessionId] = sessionId
      if (chat.home) {
        homeChat = sessionId
      }
    }
    if (homeChat) {
      await runtime.bots.setChatSession(bot.id, homeChat)
    }
    const fallbackChatId = homeChat ?? bot.chatSessionId ?? ''
    const latest = runtime.bots.list().find((entry) => entry.id === bot.id) ?? bot
    await writeBotHome(localBotHomeFilesystem, home, latest)
    if (moveRecord.avatarUpload) {
      const png = await readFile(join(home, BOT_AVATAR_FILE)).catch(() => null)
      if (png) {
        await runtime.bots
          .setAvatarImage(bot.id, png)
          .catch((error: unknown) =>
            console.warn('[bots] a moved bot kept its mascot: its picture was refused', error)
          )
      }
    }
    // The rows' new ids are recorded before they are written, so they can be taken back exactly.
    const newIds = botMoveNewRowIds(items.items, work)
    await record({
      itemUids: items.items.map((item) => newIds[String(item.uid)]!),
      workIds: work.map((row) => newIds[String(row.id)]!)
    })
    const rekey = { ids, fallbackChatId, newIds, ownerBotId: moveRecord.botId }
    await runtime.botWork.moveStore().importMoveRows(work, rekey)
    const numbers = await runtime.botItems.store().importMoveRows(items, rekey)
    // Kept in the home, so the first turn's facts and the held mail survive a turn that can't start.
    await writeFile(
      join(home, BOT_MOVE_NOTE_FILE),
      botMoveStartedTurn({
        source: state.sourceName,
        oldName: state.oldBotName,
        numbers,
        checklist: moveRecord.checklist,
        heldMail: held.map(
          (mail) => `From ${mail.from} (${mail.type}, ${mail.at}): ${mail.subject}\n${mail.body}`
        )
      })
    )
  } catch (error) {
    // Taken back now; if that fails too, the saved list is taken back before the next unpack.
    await undoUnpack(runtime, bot, done)
      .then(() => writeMoveState({ ...state, unpacking: undefined }))
      .catch((undo: unknown) => console.warn('[bots] a failed unpack wasn’t taken back yet:', undo))
    throw error
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((error: unknown) =>
      console.warn('[bots] a move’s unpack folder stayed behind:', error)
    )
  }
}

export function botMoveTargetDeps(runtime: OrcaRuntimeService): BotMoveTargetDeps {
  return {
    bots: () => runtime.bots.list(),
    update: (botId, edit) =>
      runtime.bots.update(botId, (bot) => {
        const { move, ...rest } = edit(bot)
        return { ...rest, ...(move !== undefined ? { move } : {}) }
      }),
    delete: async (botId) => {
      await runtime.bots.delete({ botId, deleteFolder: true })
    },
    readState: async (moveId) => {
      // Only a missing file means no move: an unreadable one must never read as abandoned.
      const text = await readFile(statePath(moveId), 'utf8').catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return null
          }
          throw error
        }
      )
      return text === null ? null : BotMoveStateSchema.parse(JSON.parse(text))
    },
    writeState: writeMoveState,
    unpack: (bot, state) => unpack(runtime, bot, state),
    forgetFiles: async (moveId) => {
      await rm(botMoveInbox(moveId), { recursive: true, force: true })
      await forgetUnpackLeftovers(moveId)
    },
    undoUnpack: (bot, unpacking) => undoUnpack(runtime, bot, unpacking),
    started: async (bot, state) => {
      await rm(botMoveInbox(state.moveId), { recursive: true, force: true }).catch(
        (error: unknown) => console.warn('[bots] a moved bot’s inbox stayed behind:', error)
      )
      const note = await readFile(join(botHomeFolder(bot), BOT_MOVE_NOTE_FILE), 'utf8').catch(
        () =>
          `You moved here from ${state.sourceName}; ${state.oldBotName} stays there for questions.`
      )
      // The move is done either way; the note stays in the home for a turn that can't start now.
      void runtimeBotChats(runtime)
        .sendToChat(
          bot.id,
          `${note}\n\n(This is also in ${BOT_MOVE_NOTE_FILE} in your home.)`,
          'bot-created'
        )
        .catch((error: unknown) => console.warn('[bots] a moved bot’s first turn failed:', error))
    },
    now: () => Date.now()
  }
}
