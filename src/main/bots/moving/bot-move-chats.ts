// A moved bot's chats, Claude's for now: each transcript found from Orca's own records, carried, and
// re-homed on the new computer, where Claude files a transcript under its working folder and records
// that folder in its lines. Only that one path is rewritten; anything else naming the old home stays
// as history. Native chat then adopts the re-homed transcript, which rebuilds Orca's view of it.
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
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
  const out = createWriteStream(input.destinationPath, { flags: 'wx', mode: 0o600 })
  const lines = createInterface({ input: createReadStream(input.sourcePath), crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const ok = out.write(`${rehomeLine(line, input.oldHome, input.newHome)}\n`)
      if (!ok) {
        await new Promise<void>((resolve) => out.once('drain', () => resolve()))
      }
    }
    await new Promise<void>((resolve, reject) =>
      out.end((error?: Error | null) => (error ? reject(error) : resolve()))
    )
  } catch (error) {
    out.destroy()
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
