// A moved bot's chats, Claude's for now: each transcript found from Orca's own records, carried, and
// re-homed on the new computer, where Claude files a transcript under its working folder and records
// that folder in its lines. Only that one path is rewritten; anything else naming the old home stays
// as history. Native chat then adopts the re-homed transcript, which rebuilds Orca's view of it.
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { pipeline } from 'node:stream/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'

// Claude cuts longer bucket names to `<first 200>-<hash>`; such a home's chats aren't carried yet.
const CLAUDE_BUCKET_NAME_MAX_LENGTH = 200

export const BotMoveChatSchema = lazyZodSchema(() =>
  z.object({
    /** The chat's id on the old computer, which item rows name. */
    sessionId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
    /** Claude's own conversation id, its transcript's file name. */
    providerSessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    home: z.boolean()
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

export function botMoveTranscriptPath(chat: Pick<BotMoveChat, 'sessionId'>): string {
  return `chat/${chat.sessionId}/transcript.jsonl`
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
}): Promise<void> {
  if (
    await stat(input.destinationPath).then(
      () => true,
      () => false
    )
  ) {
    throw new Error('bot-move-transcript-exists')
  }
  await mkdir(join(input.destinationPath, '..'), { recursive: true })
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
      createWriteStream(input.destinationPath, { flags: 'wx', mode: 0o600 })
    )
  } catch (error) {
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
