// Where each carried chat's files go on the new computer, for the new bot's home.
import { dirname } from 'node:path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { botMoveCodexRolloutPath, codexRolloutDestination } from './bot-move-codex-chats'
import {
  type BotMoveChat,
  botMoveChatDestination,
  botMoveGrokSessionPath,
  botMoveTranscriptPath
} from './bot-move-chats'

/** Each file or folder a carried chat places here, by its package path; null when the chat can't
 *  be placed for this home (it starts fresh). */
export async function botMoveChatPlacements(
  runtime: OrcaRuntimeService,
  chat: BotMoveChat,
  home: string,
  roots: { claudeProjects: string; grokSessions: string; droidSessions: string }
): Promise<{ source: string; destination: string }[] | null> {
  if (chat.agent === 'codex') {
    const codexHome = await botMoveCodexHome(runtime)
    return codexHome && chat.codexRollouts
      ? chat.codexRollouts.map((homePath) => ({
          source: botMoveCodexRolloutPath(chat, homePath),
          destination: codexRolloutDestination(codexHome, homePath)
        }))
      : null
  }
  const destination = botMoveChatDestination(chat, home, roots)
  const source = chat.agent === 'grok' ? botMoveGrokSessionPath(chat) : botMoveTranscriptPath(chat)
  return destination ? [{ source, destination }] : null
}

/** The Codex home a bot's new chat resumes from here: the account home a new chat picks. */
async function botMoveCodexHome(runtime: OrcaRuntimeService): Promise<string | null> {
  const accountHome = await runtime.resolveStructuredAgentAccountHome('codex')
  const store = structuredAgentRuntimeMetadata('codex')?.transcriptImport?.conversationStore({
    accountHome,
    launchEnv: process.env
  })
  return store ? dirname(store) : null
}
