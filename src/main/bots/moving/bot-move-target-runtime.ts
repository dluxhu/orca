// The new computer's side of a move, on this runtime: the move's record beside the profile (with the
// package's key, never on the bot record, which clients read), the inbox the package is carried
// into, and the unpack that lays the old bot's home, chats and rows under the new bot.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copyPath } from '../../../shared/copy-path'
import {
  BotMoveItemRowsSchema,
  BotMoveRecordSchema,
  BotMoveRowsSchema,
  BotMoveStateSchema
} from './bot-move-target-schemas'
import type { Bot } from '../../../shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from '../workspaces/bot-home'
import { closeBotSession, runtimeBotChats } from '../chats/bot-chat-session'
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
import { BotMoveChatsSchema } from './bot-move-chats'
import { publishBotMoveChat, unpublishBotMoveChat } from './bot-move-chat-publish'
import { adoptBotMoveChat } from './bot-move-chat-adopt'
import { isCarriedBackgroundRun } from './bot-move-background-runs'
import { botMoveInboxReceived, receiveBotMoveChunk } from './bot-move-orca-carry'
import {
  botMoveChatPlacements,
  botMoveChatRootsHere,
  layKimiIndexLine
} from './bot-move-chat-placements'
import { resetBotMoveHome } from './bot-move-home'
import { writeBotMoveNumbersNote } from './bot-move-numbers-note'
import {
  layBotMoveRegistrations,
  readBotMoveRegistrations,
  readJson,
  undoBotMoveRegistrations
} from './bot-move-target-registrations'
import { BotMoveHeldMailSchema, botMoveFolder, botMoveRowSchemas } from './bot-move-source-runtime'
import { botMoveStartedTurn } from './bot-move-texts'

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

/** Takes back what an unpack did, in the order it did it backwards; each step is safe to repeat. */
async function undoUnpack(
  runtime: OrcaRuntimeService,
  bot: Bot,
  done: BotMoveUnpacking
): Promise<void> {
  if (done.homeChat) {
    await runtime.parts.bots.records.setHome(bot.id, 'owner', {
      sessionId: done.homeChat,
      agent: bot.agent
    })
  }
  if (done.itemUids.length > 0) {
    await runtime.parts.bots.botItems.store().dropMoveRows(done.itemUids)
  }
  if (done.workIds.length > 0) {
    await runtime.parts.bots.botWork.moveStore().dropMoveRows(done.workIds)
  }
  await undoBotMoveRegistrations(runtime, bot, done)
  for (const sessionId of done.chats) {
    await closeBotSession(runtime, sessionId, 'bot-move-undone').catch(() => undefined)
  }
  for (const written of done.written) {
    await unpublishBotMoveChat(written)
  }
  await resetBotMoveHome(
    runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? bot,
    botHomeFolder(bot)
  )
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
    if (
      error instanceof BotMovePackageError &&
      error.code !== 'bot-move-package-destination-exists'
    ) {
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
    const registrations = await readBotMoveRegistrations(staging)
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
    const roots = botMoveChatRootsHere()
    // A chat on another agent than the bot's can't be adopted as the bot's: it starts fresh.
    for (const chat of carried.chats.filter((entry) => entry.agent === bot.agent)) {
      if (!chat.home && (await isCarriedBackgroundRun(staging, chat))) {
        continue
      }
      const placements = await botMoveChatPlacements(runtime, chat, home, roots)
      if (!placements) {
        continue
      }
      for (const { source, destination } of placements) {
        const temp = `${destination}.orca-move-${state.moveId}`
        const entry: BotMoveUnpacking['written'][number] = { agent: chat.agent, temp, destination }
        // Listed before anything is made: the temp name is this move's alone, so undo may always
        // remove it; the destination only by what the move records it made there.
        await record({ written: [...done.written, entry] })
        await publishBotMoveChat({
          source: join(staging, ...source.split('/')),
          written: entry,
          oldHome: carried.oldHome,
          newHome: home,
          owned: () => record({ written: [...done.written] })
        })
      }
      await layKimiIndexLine(chat, home, roots)
      const sessionId = randomUUID()
      await record({ chats: [...done.chats, sessionId] })
      await adoptBotMoveChat(runtime, bot, chat, {
        staging,
        sessionId,
        source: state.sourceName,
        home,
        moveId: state.moveId
      })
      ids[chat.sessionId] = sessionId
      if (chat.home) {
        homeChat = sessionId
      }
    }
    if (homeChat) {
      await runtime.parts.bots.records.setHome(bot.id, 'owner', {
        sessionId: homeChat,
        agent: bot.agent
      })
    }
    const fallbackChatId = homeChat ?? bot.chatSessionId ?? ''
    const latest = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? bot
    await writeBotHome(localBotHomeFilesystem, home, latest)
    if (moveRecord.avatarUpload) {
      const png = await readFile(join(home, BOT_AVATAR_FILE)).catch(() => null)
      if (png) {
        await runtime.parts.bots.records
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
    await runtime.parts.bots.botWork.moveStore().importMoveRows(work, rekey)
    const numbers = await runtime.parts.bots.botItems.store().importMoveRows(items, rekey)
    // In the home, so a failed unpack's reset takes it back with the rest.
    const numbersNote = await writeBotMoveNumbersNote(home, {
      source: state.sourceName,
      at: new Date(),
      numbers
    })
    await layBotMoveRegistrations(runtime, registrations, {
      bot,
      moveId: state.moveId,
      chatIds: ids,
      done,
      record
    })
    // Kept in the home, so the first turn's facts and the held mail survive a turn that can't start.
    await writeFile(
      join(home, BOT_MOVE_NOTE_FILE),
      botMoveStartedTurn({
        source: state.sourceName,
        oldName: state.oldBotName,
        numbers,
        numbersNote,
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
    bots: () => runtime.parts.bots.records.list(),
    update: (botId, edit) =>
      runtime.parts.bots.records.update(botId, (bot) => {
        const { move, ...rest } = edit(bot)
        return { ...rest, ...(move !== undefined ? { move } : {}) }
      }),
    delete: async (botId) => {
      await runtime.parts.bots.records.delete({ botId, deleteFolder: true })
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
    inboxReceived: (moveId, total) => botMoveInboxReceived(botMoveInbox(moveId), total),
    receiveChunk: (moveId, piece) => receiveBotMoveChunk(botMoveInbox(moveId), piece),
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
          'owner',
          `${note}\n\n(This is also in ${BOT_MOVE_NOTE_FILE} in your home.)`,
          'bot-created'
        )
        .catch((error: unknown) => console.warn('[bots] a moved bot’s first turn failed:', error))
    },
    now: () => Date.now()
  }
}
