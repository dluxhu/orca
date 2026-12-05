// A moved bot's chats, Claude's, Grok's and Codex's for now: each conversation found from Orca's own records,
// carried, and re-homed on the new computer. Claude files a transcript under its working folder and
// records that folder in its lines; Grok files a session folder under it and records the folder in
// its summary. Only that one path is rewritten; anything else naming the old home stays as history.
// Codex's rollouts move unchanged (`bot-move-codex-chats.ts`).
// Native chat then adopts the re-homed conversation, which rebuilds Orca's view of it.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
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

/** A Codex rollout's path in Codex's home, as a package names it. */
export const CODEX_ROLLOUT_HOME_PATH =
  /^(?:sessions|archived_sessions)\/\d{4}\/\d{2}\/\d{2}\/rollout-[A-Za-z0-9_.-]{1,200}\.jsonl(?:\.zst)?$/

/** Agents whose chats a move carries; another agent's start fresh on the new computer. */
export const BOT_MOVE_CHAT_AGENTS = ['claude', 'grok', 'codex'] as const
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
    agent: z.enum(BOT_MOVE_CHAT_AGENTS).default('claude'),
    /** Codex: each rollout the chat reads, its own first, by its path in Codex's home. */
    codexRollouts: z.array(z.string().regex(CODEX_ROLLOUT_HOME_PATH)).min(1).max(1000).optional()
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
    await (agent === 'grok'
      ? mkdir(destination)
      : open(destination, 'wx', 0o600).then((handle) => handle.close()))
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

export type BotMoveWrittenChat = {
  agent: BotMoveChatAgent
  /** Named for this move only: always the move's to remove. */
  temp: string
  destination: string
  /** What the move placed, by SHA-256, each recorded only once placed: a transcript's own (`.`), a
   *  session folder's by relative path. Undo removes a file only while it still holds those bytes
   *  (an inode can be reused once a file is deleted). */
  placed?: Record<string, string>
  /** Grok: the move made the session folder itself (recorded once it did). */
  folderMade?: boolean
}

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    await pipeline(createReadStream(path), hash)
    return hash.digest('hex')
  } catch {
    return null
  }
}

async function filesUnder(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    out.push(
      ...(entry.isDirectory() ? await filesUnder(join(folder, entry.name), relative) : [relative])
    )
  }
  return out
}

/** A hard link: placed only where nothing is, any existing file left untouched. */
async function placeNew(from: string, to: string): Promise<void> {
  await link(from, to).catch((error: unknown) => {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  })
  await rm(from, { force: true })
}

/** Writes a conversation under a name only this move uses (`temp`), then publishes it where nothing
 *  is, never replacing anything: a transcript by a hard link; a session folder by making the folder
 *  exclusively and linking each file into it. Each file, and the folder, is recorded as the move's
 *  only after it was placed: a stop in between leaves a file undo won't touch (the next unpack then
 *  refuses its place, to be cleared by hand), never one undo takes from someone else. */
export async function publishBotMoveChat(input: {
  source: string
  written: BotMoveWrittenChat
  oldHome: string
  newHome: string
  owned: () => Promise<void>
}): Promise<void> {
  const { agent, temp, destination } = input.written
  const homes = { oldHome: input.oldHome, newHome: input.newHome }
  const placed: Record<string, string> = {}
  input.written.placed = placed
  if (agent !== 'grok') {
    if (agent === 'claude') {
      await rehomeClaudeTranscript({ sourcePath: input.source, destinationPath: temp, ...homes })
    } else {
      await reserveBotMoveChat(agent, temp)
      await copyFile(input.source, temp)
    }
    const sha256 = (await sha256Of(temp)) ?? ''
    try {
      await placeNew(temp, destination)
    } catch (error) {
      // A Codex fork's parent may already be here (a chat moved back): the same bytes are kept.
      if (agent !== 'codex' || (await sha256Of(destination)) !== sha256) {
        throw error
      }
      await rm(temp, { force: true })
      return
    }
    placed['.'] = sha256
    await input.owned()
    return
  }
  await rehomeGrokSession({ sourceFolder: input.source, destination: temp, ...homes })
  await mkdir(dirname(destination), { recursive: true })
  await mkdir(destination).catch((error: unknown) => {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  })
  input.written.folderMade = true
  await input.owned()
  for (const file of await filesUnder(temp)) {
    const from = join(temp, ...file.split('/'))
    const to = join(destination, ...file.split('/'))
    const sha256 = (await sha256Of(from)) ?? ''
    await mkdir(dirname(to), { recursive: true })
    await placeNew(from, to)
    placed[file] = sha256
    await input.owned()
  }
  await rm(temp, { recursive: true, force: true })
}

/** Takes one placed file back: moved aside first (an atomic step nothing can slip into), checked
 *  there, and removed only if it holds the move's bytes; anything else goes back where it was. If
 *  something new took its place meanwhile, this fails naming the aside file, so nothing is lost and
 *  undo can run again (an aside file left by an earlier run is checked first). */
async function takeBackFile(path: string, sha256: string, aside: string): Promise<void> {
  const pending = await lstat(aside).then(
    () => true,
    () => false
  )
  if (!pending) {
    // Only a file that is already gone counts as taken back; any other failure keeps the record.
    const moved = await rename(path, aside).then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return false
        }
        throw error
      }
    )
    if (!moved) {
      return
    }
  }
  if ((await sha256Of(aside)) === sha256) {
    await rm(aside, { force: true })
    return
  }
  await link(aside, path).catch((error: unknown) => {
    throw isExists(error)
      ? new Error(`bot-move-undo-conflict: another file waits at ${aside}`)
      : error
  })
  await rm(aside, { force: true })
}

/** Takes back one `publishBotMoveChat`, never anything another put there: the move-named temp
 *  always; each file the move recorded placing, by `takeBackFile`; a session folder the move made,
 *  only if that leaves it empty. */
export async function unpublishBotMoveChat(written: BotMoveWrittenChat): Promise<void> {
  await rm(written.temp, { recursive: true, force: true })
  const placed = Object.entries(written.placed ?? {})
  for (const [index, [file, sha256]] of placed.entries()) {
    const path = file === '.' ? written.destination : join(written.destination, ...file.split('/'))
    await takeBackFile(path, sha256, `${written.temp}.undo-${index}`)
  }
  if (written.agent !== 'grok') {
    return
  }
  const folders = [...new Set(placed.flatMap(([file]) => parentsOf(file)))].sort(
    (left, right) => right.length - left.length
  )
  for (const folder of [
    ...folders.map((relative) => join(written.destination, ...relative.split('/'))),
    ...(written.folderMade ? [written.destination] : [])
  ]) {
    // Not recursive: a folder that isn't empty (another wrote into it) stays, with what it holds.
    await rmdir(folder).catch(() => undefined)
  }
}

function parentsOf(file: string): string[] {
  const parts = file.split('/').slice(0, -1)
  return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}

function isExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}
