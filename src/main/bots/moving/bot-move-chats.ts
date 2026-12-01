// A moved bot's chats, Claude's and Grok's for now: each conversation found from Orca's own records,
// carried, and re-homed on the new computer. Claude files a transcript under its working folder and
// records that folder in its lines; Grok files a session folder under it and records the folder in
// its summary. Only that one path is rewritten; anything else naming the old home stays as history.
// Native chat then adopts the re-homed conversation, which rebuilds Orca's view of it.
import { createReadStream, createWriteStream } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { pipeline } from 'node:stream/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { grokEncodedCwdDirName } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { copyPath } from '../../../shared/copy-path'

// Claude cuts longer bucket names to `<first 200>-<hash>`; such a home's chats aren't carried yet.
const CLAUDE_BUCKET_NAME_MAX_LENGTH = 200

/** Agents whose chats a move carries; another agent's start fresh on the new computer. */
export const BOT_MOVE_CHAT_AGENTS = ['claude', 'grok'] as const
export type BotMoveChatAgent = (typeof BOT_MOVE_CHAT_AGENTS)[number]

export function isBotMoveChatAgent(agent: string): agent is BotMoveChatAgent {
  return BOT_MOVE_CHAT_AGENTS.some((entry) => entry === agent)
}

export const BotMoveChatSchema = lazyZodSchema(() =>
  z.object({
    /** The chat's id on the old computer, which item rows name. */
    sessionId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
    /** Claude's own conversation id, its transcript's file name. */
    providerSessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    home: z.boolean(),
    /** Absent in a package from the first builds, which carried Claude's only. */
    agent: z.enum(BOT_MOVE_CHAT_AGENTS).default('claude')
  })
)
export type BotMoveChat = z.infer<typeof BotMoveChatSchema>

export const BotMoveChatsSchema = lazyZodSchema(() =>
  z.object({
    /** The old home's absolute path: the one path re-homing rewrites. */
    oldHome: z.string().min(1).max(4096),
    chats: z.array(BotMoveChatSchema).max(10_000)
  })
)
export type BotMoveChats = z.infer<typeof BotMoveChatsSchema>

/** A Claude chat's transcript in the package. */
export function botMoveTranscriptPath(chat: Pick<BotMoveChat, 'sessionId'>): string {
  return `chat/${chat.sessionId}/transcript.jsonl`
}

/** A Grok chat's session folder in the package. */
export function botMoveGrokSessionPath(chat: Pick<BotMoveChat, 'sessionId'>): string {
  return `chat/${chat.sessionId}/session`
}

/** Where the conversation goes for the new home: Claude's transcript file, or Grok's session
 *  folder. Null when the home's name is too long for the agent's folder names. */
export function botMoveChatDestination(
  chat: Pick<BotMoveChat, 'agent' | 'providerSessionId'>,
  home: string,
  roots: { claudeProjects: string; grokSessions: string }
): string | null {
  if (chat.agent === 'claude') {
    return claudeTranscriptFileFor(roots.claudeProjects, home, chat.providerSessionId)
  }
  const bucket = grokEncodedCwdDirName(home)
  return bucket ? join(roots.grokSessions, bucket, chat.providerSessionId) : null
}

/** Copies a Grok session folder to `destination`, its summary's recorded folder rewritten from
 *  `oldHome` to `newHome`. Refuses to overwrite a session. */
export async function rehomeGrokSession(input: {
  sourceFolder: string
  destination: string
  oldHome: string
  newHome: string
  /** Already made, empty, by the caller (`reserveBotMoveChat`): filled, never removed here. */
  reserved?: true
}): Promise<void> {
  if (!input.reserved) {
    await reserveBotMoveChat('grok', input.destination)
  }
  try {
    // Into the folder made for it, entry by entry: fs.cp refuses an existing destination folder.
    for (const name of await readdir(input.sourceFolder)) {
      await copyPath(join(input.sourceFolder, name), join(input.destination, name), {
        recursive: true,
        errorOnExist: true,
        force: false
      })
    }
    const summaryPath = join(input.destination, 'summary.json')
    const text = await readFile(summaryPath, 'utf8').catch(() => null)
    if (text !== null) {
      const summary: unknown = JSON.parse(text)
      if (summary && typeof summary === 'object' && 'info' in summary) {
        const info = summary.info
        if (info && typeof info === 'object' && 'cwd' in info && info.cwd === input.oldHome) {
          await writeFile(
            summaryPath,
            JSON.stringify({ ...summary, info: { ...info, cwd: input.newHome } })
          )
        }
      }
    }
  } catch (error) {
    // Ours either way: made by this call or reserved by the caller, never someone else's.
    await rm(input.destination, { recursive: true, force: true })
    throw error
  }
}

/** Makes the conversation's destination, empty, failing when anything is already there: only what
 *  this makes is ever the move's to take back. */
export async function reserveBotMoveChat(
  agent: BotMoveChatAgent,
  destination: string
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await (agent === 'claude'
      ? open(destination, 'wx', 0o600).then((handle) => handle.close())
      : mkdir(destination))
  } catch (error) {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  }
}

/** Where Claude looks for a conversation run in `home`: `<projects>/<encoded home>/<id>.jsonl`. */
export function claudeTranscriptFileFor(
  projectsDir: string,
  home: string,
  providerSessionId: string
): string | null {
  const bucket = encodeClaudeProjectPath(home)
  return bucket.length > CLAUDE_BUCKET_NAME_MAX_LENGTH
    ? null
    : join(projectsDir, bucket, `${providerSessionId}.jsonl`)
}

/** Copies a transcript line by line, rewriting each line's recorded working folder from `oldHome` to
 *  `newHome`. A line that isn't JSON is kept as it is. Refuses to overwrite a transcript. */
export async function rehomeClaudeTranscript(input: {
  sourcePath: string
  destinationPath: string
  oldHome: string
  newHome: string
  /** Already made, empty, by the caller (`reserveBotMoveChat`): written into, never removed here. */
  reserved?: true
}): Promise<void> {
  if (!input.reserved) {
    await reserveBotMoveChat('claude', input.destinationPath)
  }
  let rest = ''
  // A character split across two reads is joined, not turned into two replacement marks.
  const decoder = new StringDecoder('utf8')
  const rehome = (line: string) => rehomeLine(line, input.oldHome, input.newHome)
  const lines = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const parts = (rest + decoder.write(chunk)).split('\n')
      rest = parts.pop() ?? ''
      callback(null, parts.map((line) => `${rehome(line)}\n`).join(''))
    },
    flush(callback) {
      const last = rest + decoder.end()
      callback(null, last ? `${rehome(last)}\n` : '')
    }
  })
  try {
    // One pipeline: a read, write or full-disk error rejects here instead of escaping as an event.
    await pipeline(
      createReadStream(input.sourcePath),
      lines,
      createWriteStream(input.destinationPath, { flags: 'w', mode: 0o600 })
    )
  } catch (error) {
    // Ours either way: made by this call or reserved by the caller, never someone else's.
    await rm(input.destinationPath, { force: true })
    throw error
  }
}

function rehomeLine(line: string, oldHome: string, newHome: string): string {
  if (!line.includes(JSON.stringify(oldHome).slice(1, -1))) {
    return line
  }
  try {
    const value: unknown = JSON.parse(line)
    if (value && typeof value === 'object' && 'cwd' in value && value.cwd === oldHome) {
      return JSON.stringify({ ...value, cwd: newHome })
    }
  } catch {
    // Not a JSON line: history as it was.
  }
  return line
}

/** Writes a conversation under a name only this move uses (`temp`), reports that name's inode,
 *  then publishes it at `destination` only if nothing is there: a transcript by a hard link, which
 *  fails on any existing file, a session folder by a rename after a check (a rename never replaces a
 *  folder with content). The inode is the proof, kept in the undo list, that a destination is this
 *  move's to remove. */
export async function publishBotMoveChat(input: {
  agent: BotMoveChatAgent
  source: string
  temp: string
  destination: string
  oldHome: string
  newHome: string
  owned: (ino: number) => Promise<void>
}): Promise<void> {
  const homes = { oldHome: input.oldHome, newHome: input.newHome }
  await (input.agent === 'claude'
    ? rehomeClaudeTranscript({ sourcePath: input.source, destinationPath: input.temp, ...homes })
    : rehomeGrokSession({ sourceFolder: input.source, destination: input.temp, ...homes }))
  await input.owned((await stat(input.temp)).ino)
  if (input.agent === 'claude') {
    await link(input.temp, input.destination).catch((error: unknown) => {
      throw isExists(error) ? new Error('bot-move-transcript-exists') : error
    })
    await rm(input.temp, { force: true })
    return
  }
  if (
    await lstat(input.destination).then(
      () => true,
      () => false
    )
  ) {
    throw new Error('bot-move-transcript-exists')
  }
  await rename(input.temp, input.destination)
}

/** Takes back one `publishBotMoveChat`: its temp name always, its destination only while it is
 *  still the same file or folder this move made. */
export async function unpublishBotMoveChat(written: {
  temp: string
  destination: string
  ino?: number
}): Promise<void> {
  await rm(written.temp, { recursive: true, force: true })
  const info = await lstat(written.destination).catch(() => null)
  if (written.ino !== undefined && info?.ino === written.ino) {
    await rm(written.destination, { recursive: true, force: true })
  }
}

function isExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}
