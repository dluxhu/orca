// Brings one chat of a full export into Orca as a real chat, or takes all of it back.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Bot } from '../../shared/bot-types'
import { codexRolloutTwin } from './bot-migration-full-codex'
import {
  publishBotMoveChat,
  unpublishBotMoveChat,
  type BotMoveWrittenChat
} from './moving/bot-move-chat-publish'
import { isBotMoveFolderChat, type BotMoveChat } from './moving/bot-move-chats'
import { sha256OfFile } from './moving/bot-move-package'

export type BotFullImportChatDeps = {
  /** True while another chat on this computer holds the conversation: two writers would split it. */
  heldElsewhere: (chat: BotMoveChat) => Promise<boolean>
  /** Where the chat's files go for `home`; null when they have no place there. */
  placements: (
    chat: BotMoveChat,
    home: string
  ) => Promise<{ source: string; destination: string }[] | null>
  /** Files an agent needs beside the conversation itself (Kimi's index line). */
  placed: (chat: BotMoveChat, home: string) => Promise<void>
  adopt: (bot: Bot, sessionId: string, providerSessionId: string) => Promise<void>
  /** Takes an adopted chat back, so its conversation can be adopted again. */
  forget: (sessionId: string) => Promise<void>
  /** Lays Orca's own entries of the old chat in the new one as a note. */
  note: (input: {
    staging: string
    oldSessionId: string
    sessionId: string
    source: string
    home: string
    moveId: string
  }) => Promise<void>
  /** The bot's Home Chat, made when the file had none. */
  ensureHome: (bot: Bot) => Promise<string>
}

export type BotImportUndo = () => Promise<unknown>

/** Runs every step, last one first; one that fails never stops the others. */
export async function takeBackBotImport(undo: BotImportUndo[]): Promise<string[]> {
  const failed: string[] = []
  for (const step of undo.splice(0).toReversed()) {
    await step().catch((error: unknown) =>
      failed.push(error instanceof Error ? error.message : String(error))
    )
  }
  return failed
}

/** Another version of the conversation is where this one goes: it stays, and this chat is left out. */
export class ConversationAlreadyHere extends Error {}

/** Whether `here` is the carried file, or that file with more lines after it: a deleted bot's chat
 *  that went on after the export. */
async function holdsFile(carried: string, here: string): Promise<boolean> {
  const { size } = await stat(carried)
  const digest = createHash('sha256')
  if (here.endsWith('.jsonl') && size > 0) {
    await pipeline(createReadStream(here, { end: size - 1 }), digest)
    return digest.digest('hex') === (await sha256OfFile(carried))
  }
  return (await sha256OfFile(here)) === (await sha256OfFile(carried))
}

/** Whether the conversation is already here, as after its bot was deleted here. */
async function holdsSameConversation({
  agent,
  temp,
  destination
}: BotMoveWrittenChat): Promise<boolean> {
  try {
    const all = isBotMoveFolderChat(agent)
      ? (await readdir(temp, { recursive: true, withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => relative(temp, join(entry.parentPath, entry.name)))
      : ['']
    // The agent rewrites the small files beside a history as the chat goes on.
    const histories = all.filter((file) => file.endsWith('.jsonl'))
    const files = histories.length > 0 ? histories : all
    for (const file of files) {
      if (!(await holdsFile(join(temp, file), join(destination, file)))) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

/** Places one chat's conversation and adopts it as the bot's; a refusal leaves nothing of it. */
export async function bringFullImportChat(
  deps: BotFullImportChatDeps,
  chat: BotMoveChat,
  to: { bot: Bot; home: string; staging: string; oldHome: string; source: string; importId: string }
): Promise<{ sessionId: string; undo: BotImportUndo[] }> {
  const undo: BotImportUndo[] = []
  try {
    const placements = await deps.placements(chat, to.home)
    if (!placements) {
      throw new Error("its conversation has no place for this bot's folder")
    }
    const anotherVersion = () =>
      new ConversationAlreadyHere('another version of its conversation is already on this computer')
    for (const { source, destination } of placements) {
      const carried = join(to.staging, ...source.split('/'))
      const twin = chat.agent === 'codex' ? await codexRolloutTwin(carried, destination) : 'free'
      if (twin === 'other') {
        throw anotherVersion()
      }
      if (twin === 'held') {
        continue
      }
      const written: BotMoveWrittenChat = {
        agent: chat.agent,
        temp: `${destination}.orca-import-${to.importId}`,
        destination
      }
      undo.push(() => unpublishBotMoveChat(written))
      await publishBotMoveChat({
        source: carried,
        written,
        oldHome: to.oldHome,
        newHome: to.home,
        owned: async () => undefined
      }).catch(async (error: unknown) => {
        if (!(error instanceof Error && error.message === 'bot-move-transcript-exists')) {
          throw error
        }
        if (written.folderMade || !(await holdsSameConversation(written))) {
          throw anotherVersion()
        }
        // Never this import's, so an undo leaves it.
        await rm(written.temp, { recursive: true, force: true })
      })
    }
    await deps.placed(chat, to.home)
    const sessionId = randomUUID()
    undo.push(() => deps.forget(sessionId))
    await deps.adopt(to.bot, sessionId, chat.providerSessionId)
    await deps.note({
      staging: to.staging,
      oldSessionId: chat.sessionId,
      sessionId,
      source: to.source,
      home: to.home,
      moveId: to.importId
    })
    return { sessionId, undo }
  } catch (error) {
    const left = await takeBackBotImport(undo)
    if (left.length === 0) {
      throw error
    }
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} (not taken back: ${left.join('; ')})`,
      { cause: error }
    )
  }
}
