// The old bot's chats as a move carries them: Claude's transcript, or Grok's session folder, found
// from Orca's own records of the bot's chats, never from a path a client sends.
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { botHomeFolder } from '../bot-home'
import { isBotOwnChat } from '../bot-own-chat'
import type { BotMovePackageEntry } from './bot-move-package'
import {
  botMoveGrokSessionPath,
  botMoveTranscriptPath,
  isBotMoveChatAgent,
  type BotMoveChat
} from './bot-move-chats'

/** The bot's own chats on this computer. */
export function botMoveBotChats(runtime: OrcaRuntimeService, bot: Bot) {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return []
  }
  const db = runtime.getOrchestrationDb()
  return store
    .listRecords()
    .filter(
      (record) =>
        botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
        isBotOwnChat(record, db, store)
    )
}

/** Every regular file under `folder`, as package paths under `prefix`; links are never followed. */
async function folderEntries(folder: string, prefix: string): Promise<BotMovePackageEntry[]> {
  const entries: BotMovePackageEntry[] = []
  for (const name of (await readdir(folder)).sort()) {
    const path = join(folder, name)
    const info = await lstat(path)
    if (info.isDirectory()) {
      entries.push(...(await folderEntries(path, `${prefix}/${name}`)))
    } else if (info.isFile()) {
      entries.push({ path: `${prefix}/${name}`, sourcePath: path })
    }
  }
  return entries
}

/** The bot's own chats on an agent a move carries, each with its files as the package holds them. */
export async function readBotMoveTranscripts(runtime: OrcaRuntimeService, bot: Bot) {
  const home = botHomeFolder(bot)
  const found: (Omit<BotMoveChat, 'home'> & { files: BotMovePackageEntry[] })[] = []
  for (const record of botMoveBotChats(runtime, bot)) {
    const providerSessionId = record.providerHandleChain.at(-1)?.handle.nativeId
    const agent = record.provider
    // Another agent's chats start fresh on the new computer.
    if (!isBotMoveChatAgent(agent) || !providerSessionId) {
      continue
    }
    const path = await resolveSessionFilePath(agent, providerSessionId, { cwd: home }).catch(
      () => null
    )
    if (!path) {
      continue
    }
    const chat = { sessionId: record.sessionId, providerSessionId, agent }
    // Claude keeps one transcript; Grok a session folder, its summary beside the history.
    const files =
      agent === 'claude'
        ? [{ path: botMoveTranscriptPath(chat), sourcePath: path }]
        : await folderEntries(dirname(path), botMoveGrokSessionPath(chat)).catch(() => [])
    if (files.length > 0) {
      found.push({ ...chat, files })
    }
  }
  return found
}
