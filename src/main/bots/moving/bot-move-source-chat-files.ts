// Where a chat's conversation is on the old computer, per agent, from the handle Orca recorded for
// it: never from a path a client sends. Pi's handle names its transcript; the others an id.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DROID_TRANSCRIPT_IMPORT } from '../../droid/droid-transcript-import'
import { KIMI_TRANSCRIPT_IMPORT } from '../../kimi/kimi-transcript-import'
import { readPiSessionHeader } from '../../pi/rpc/launch/pi-session-header'
import { piSessionHistorySessionsDir } from '../../ai-vault/discovery/session-scanner-agent-sources'
import { sessionIdFromFileName } from '../../ai-vault/parsing/session-scanner-accumulator'
import {
  kimiSessionDirFromWirePath,
  resolveKimiSessionsDir
} from '../../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { admitTranscriptPath } from '../../native-chat/transcript-discovery/transcript-path-admission'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import type { BotMoveChatAgent } from './bot-move-chats'

const PROVIDER_ID = /^[A-Za-z0-9_-]{1,200}$/

export type BotMoveChatFile = {
  /** The transcript, or a file in the session folder (Grok, Kimi). */
  path: string
  providerSessionId: string
  fileName?: string
  kimiIndex?: Record<string, unknown>
}

export async function findBotMoveChatFile(
  agent: BotMoveChatAgent,
  nativeId: string,
  home: string
): Promise<BotMoveChatFile | null> {
  if (agent === 'pi') {
    const path = (await admitTranscriptPath(piSessionHistorySessionsDir(), nativeId))?.path
    const header = path ? await readPiSessionHeader(path) : null
    const providerSessionId = header?.id ?? (path ? sessionIdFromFileName(path) : '')
    return path && PROVIDER_ID.test(providerSessionId)
      ? { path, providerSessionId, fileName: basename(path) }
      : null
  }
  if (!PROVIDER_ID.test(nativeId)) {
    return null
  }
  if (agent === 'kimi') {
    const store = resolveKimiSessionsDir()
    const wire = await KIMI_TRANSCRIPT_IMPORT.findTranscript({
      providerSessionId: nativeId,
      store,
      launchEnv: process.env,
      workspaceCwd: home
    })
    const kimiIndex = wire
      ? await kimiIndexLine(join(dirname(store), 'session_index.jsonl'), nativeId)
      : null
    return wire && kimiIndex
      ? {
          path: join(kimiSessionDirFromWirePath(wire), 'state.json'),
          providerSessionId: nativeId,
          kimiIndex
        }
      : null
  }
  const path = await (agent === 'droid'
    ? DROID_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: nativeId,
        store: join(homedir(), '.factory', 'sessions'),
        launchEnv: process.env,
        workspaceCwd: home
      })
    : resolveSessionFilePath(agent, nativeId, { cwd: home }))
  return path
    ? {
        path,
        providerSessionId: nativeId,
        ...(agent === 'omp' ? { fileName: basename(path) } : {})
      }
    : null
}

/** The session's last line in Kimi's index (a later line wins, as Kimi reads it). */
async function kimiIndexLine(
  indexPath: string,
  sessionId: string
): Promise<Record<string, unknown> | null> {
  // shortcut: reads the whole index; fine for one home's sessions, stream it if indexes grow large.
  const text = await readFile(indexPath, 'utf8').catch(() => '')
  let found: Record<string, unknown> | null = null
  for (const line of text.split('\n')) {
    try {
      const value: unknown = JSON.parse(line)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be a plain object above; its fields stay unknown.
        const record = value as Record<string, unknown>
        if (record.sessionId === sessionId) {
          found = record
        }
      }
    } catch {
      // Not a line Kimi reads either.
    }
  }
  return found
}
