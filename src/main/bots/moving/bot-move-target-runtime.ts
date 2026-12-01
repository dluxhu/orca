// The new computer's side of a move, on this runtime: the move's record beside the profile (with the
// package's key, never on the bot record, which clients read), the inbox the package is carried
// into, and the unpack that lays the old bot's home, chats and rows under the new bot.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copyPath } from '../../../shared/copy-path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { Bot } from '../../../shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { claudeProjectsHostDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from '../bot-home'
import { closeBotSession, runtimeBotChats, startBotSession } from '../bot-chat-session'
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import { BOT_AVATAR_FILE } from '../../../shared/bot-avatar'
import type { BotMoveTargetDeps, BotMoveTargetState } from './bot-move-target'
import { readBotMovePackage } from './bot-move-package-read'
import {
  BotMoveChatsSchema,
  botMoveTranscriptPath,
  claudeTranscriptFileFor,
  rehomeClaudeTranscript
} from './bot-move-chats'
import { BOT_MOVE_GENERATED_HOME_FILES } from './bot-move-home'
import { BotMoveHeldMailSchema, botMoveFolder, botMoveRowSchemas } from './bot-move-source-runtime'
import { botMoveStartedTurn } from './bot-move-texts'

/** Rows as a package carries them, read back on the new computer. */
export const BotMoveRowsSchema = lazyZodSchema(() => z.array(z.record(z.string(), z.unknown())))
export const BotMoveItemRowsSchema = lazyZodSchema(() =>
  z.object({ items: BotMoveRowsSchema, links: BotMoveRowsSchema, events: BotMoveRowsSchema })
)

const StateSchema = lazyZodSchema(() =>
  z.object({
    moveId: z.string(),
    botId: z.string(),
    sourceDevice: z.string().nullable(),
    oldBotId: z.string(),
    oldBotName: z.string(),
    sourceName: z.string(),
    package: z.object({ sha256: z.string(), key: z.string(), bytes: z.number() }).optional(),
    importing: z.literal(true).optional(),
    imported: z.literal(true).optional(),
    done: z.literal(true).optional()
  })
)

const MoveRecordSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    checklist: z.array(z.string()),
    avatarUpload: z.boolean()
  })
)

/** The new bot's note on its move: renumbered items, what to update, the mail held for it. */
export const BOT_MOVE_NOTE_FILE = 'MOVED.md'

export function botMoveInbox(moveId: string): string {
  return join(botMoveFolder(moveId), 'inbox')
}

function statePath(moveId: string): string {
  return join(botMoveFolder(moveId), 'state.json')
}

async function writeMoveState(state: BotMoveTargetState): Promise<void> {
  await mkdir(botMoveInbox(state.moveId), { recursive: true, mode: 0o700 })
  await writeFile(statePath(state.moveId), JSON.stringify(state), { mode: 0o600 })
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

async function unpack(
  runtime: OrcaRuntimeService,
  bot: Bot,
  state: BotMoveTargetState & { package: NonNullable<BotMoveTargetState['package']> }
): Promise<void> {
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
    // A package that fails its check is no use: the bots carry it again.
    await rm(packagePath, { force: true })
    throw error
  }
  const home = botHomeFolder(bot)
  const transcripts: string[] = []
  const chats: string[] = []
  try {
    const record = await readJson(join(staging, 'record', 'move.json'), MoveRecordSchema)
    const carried = await readJson(join(staging, 'record', 'chats.json'), BotMoveChatsSchema)
    await copyPath(join(staging, 'home'), home, { recursive: true, force: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      }
    )
    const ids: Record<string, string> = { [record.botId]: bot.id }
    const projects = claudeProjectsHostDirs()[0]!
    let homeChat: string | null = null
    for (const chat of bot.agent === 'claude' ? carried.chats : []) {
      const destination = claudeTranscriptFileFor(projects, home, chat.providerSessionId)
      if (!destination) {
        continue
      }
      await rehomeClaudeTranscript({
        sourcePath: join(staging, ...botMoveTranscriptPath(chat).split('/')),
        destinationPath: destination,
        oldHome: carried.oldHome,
        newHome: home
      })
      transcripts.push(destination)
      const sessionId = await startBotSession(runtime, bot, {
        sessionId: randomUUID(),
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        resumeFrom: { providerSessionId: chat.providerSessionId }
      })
      chats.push(sessionId)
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
    if (record.avatarUpload) {
      const png = await readFile(join(home, BOT_AVATAR_FILE)).catch(() => null)
      if (png) {
        await runtime.bots
          .setAvatarImage(bot.id, png)
          .catch((error: unknown) =>
            console.warn('[bots] a moved bot kept its mascot: its picture was refused', error)
          )
      }
    }
    const held = await readJson(join(staging, 'mail', 'held.json'), BotMoveHeldMailSchema).catch(
      () => []
    )
    const work = await readJson(join(staging, 'rows', 'work.json'), BotMoveRowsSchema)
    const items = await readJson(join(staging, 'rows', 'items.json'), BotMoveItemRowsSchema)
    // The rows last: nothing after them can fail and leave them behind for a retry to repeat.
    const workStore = runtime.botWork.moveStore()
    // Marked first: if the end of this import is never recorded, no retry imports the rows twice.
    await writeMoveState({ ...state, importing: true })
    await workStore.importMoveRows(work, { ids, fallbackChatId })
    let numbers: Record<number, number>
    try {
      numbers = await runtime.botItems.store().importMoveRows(items, { ids, fallbackChatId })
    } catch (error) {
      await workStore.dropMoveRows(bot.id)
      await writeMoveState(state)
      throw error
    }
    // Kept in the home, so the first turn's facts and the held mail survive a turn that can't start.
    await writeFile(
      join(home, BOT_MOVE_NOTE_FILE),
      botMoveStartedTurn({
        source: state.sourceName,
        oldName: state.oldBotName,
        numbers,
        checklist: record.checklist,
        heldMail: held.map(
          (mail) => `From ${mail.from} (${mail.type}, ${mail.at}): ${mail.subject}\n${mail.body}`
        )
      })
    ).catch((error: unknown) =>
      console.warn('[bots] a moved bot’s move note wasn’t written:', error)
    )
  } catch (error) {
    if (bot.chatSessionId) {
      await runtime.bots.setChatSession(bot.id, bot.chatSessionId).catch(() => undefined)
    }
    for (const sessionId of chats) {
      await closeBotSession(runtime, sessionId).catch(() => undefined)
    }
    for (const path of transcripts) {
      await rm(path, { force: true })
    }
    await resetHome(bot, home).catch(() => undefined)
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
      return text === null ? null : StateSchema.parse(JSON.parse(text))
    },
    writeState: writeMoveState,
    unpack: (bot, state) => unpack(runtime, bot, state),
    started: async (bot, state) => {
      await rm(botMoveInbox(state.moveId), { recursive: true, force: true })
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
