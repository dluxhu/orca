// The old bot's chats as a move carries them: Claude's or Droid's transcript, Grok's session folder
// or Codex's rollouts, found
// from Orca's own records of the bot's chats, never from a path a client sends.
import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DROID_TRANSCRIPT_IMPORT } from '../../droid/droid-transcript-import'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { botHomeFolder } from '../bot-home'
import { isBotOwnChat } from '../bot-own-chat'
import type { BotMovePackageEntry } from './bot-move-package'
import { botMoveCodexRolloutPath, readCodexChatRollouts } from './bot-move-codex-chats'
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
    // Another agent's chats start fresh on the new computer, and the new bot adopts only chats on
    // its own agent.
    if (!isBotMoveChatAgent(agent) || agent !== bot.agent || !providerSessionId) {
      continue
    }
    const path = await (
      agent === 'droid'
        ? DROID_TRANSCRIPT_IMPORT.findTranscript({
            providerSessionId,
            store: join(homedir(), '.factory', 'sessions'),
            launchEnv: process.env,
            workspaceCwd: home
          })
        : resolveSessionFilePath(agent, providerSessionId, { cwd: home })
    ).catch(() => null)
    if (!path) {
      continue
    }
    const chat = { sessionId: record.sessionId, providerSessionId, agent }
    if (agent === 'codex') {
      const rollouts = await readCodexChatRollouts(path)
      found.push({
        ...chat,
        codexRollouts: rollouts.map((rollout) => rollout.homePath),
        files: rollouts.map((rollout) => ({
          path: botMoveCodexRolloutPath(chat, rollout.homePath),
          sourcePath: rollout.sourcePath
        }))
      })
      continue
    }
    // Claude and Droid keep one transcript; Grok a session folder, its summary beside the history.
    const files =
      agent !== 'grok'
        ? [{ path: botMoveTranscriptPath(chat), sourcePath: path }]
        : await folderEntries(dirname(path), botMoveGrokSessionPath(chat))
    if (files.length > 0) {
      found.push({ ...chat, files })
    }
  }
  return found
}
