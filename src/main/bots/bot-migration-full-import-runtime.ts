// A full import on this runtime: its bots, stores, agents' conversation folders and chat host.
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { listStructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { findConflictingStructuredAdoption } from '../native-chat/conversation-adoption/structured-agent-session-history-adoption'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeBotSession, runtimeBotChats, startBotSession } from './bot-chat-session'
import { botsRootFolder } from './bot-home'
import { ConversationAlreadyHere } from './bot-migration-full-chat'
import { withKimiFolderHere } from './bot-migration-full-check'
import { codexThreadIsElsewhere } from './bot-migration-full-codex'
import type { BotFullImportDeps } from './bot-migration-full-import'
import { requireStructuredHost } from './hosts/bot-structured-host'
import { noteBotMoveChatJournal } from './moving/bot-move-chat-journal-runtime'
import {
  botMoveChatPlacements,
  botMoveChatRootsHere,
  layKimiIndexLine
} from './moving/bot-move-chat-placements'
import { withBotMoveLookAround } from './moving/bot-move-look-around'

type Host = Awaited<ReturnType<typeof requireStructuredHost>>

/** Drops an idle chat's record: while that stays, no other chat can adopt its conversation. */
async function forgetChatRecord(host: Host, sessionId: string): Promise<void> {
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return
  }
  const forgotten = await host.serialize(sessionId, () =>
    host.deps.store.forgetIdleChat(
      { sessionId, location: record.location, idleBefore: Date.now() },
      async () => true
    )
  )
  if (forgotten !== true) {
    throw new Error(`the chat ${sessionId} is still in this computer's chat history`)
  }
}

function conversationHolder(host: Host, agent: Bot['agent'], providerSessionId: string) {
  return findConflictingStructuredAdoption({
    agent,
    providerSessionId,
    selfSessionId: '',
    ownership: listStructuredProviderSessionOwnership(host.deps.store.listConversations())
  })
}

/** Whether a chat's bot was deleted here: its record stays, but its folder is no workspace now. */
function leftByDeletedBot(runtime: OrcaRuntimeService, workspaceId: string): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  const folders = runtime.requireStore().getFolderWorkspaces?.()
  return (
    scope?.type === 'folder' &&
    folders !== undefined &&
    !folders.some((folder) => folder.id === scope.folderWorkspaceId)
  )
}

export function botFullImportDeps(runtime: OrcaRuntimeService): BotFullImportDeps {
  const roots = botMoveChatRootsHere()
  return {
    bots: runtime.bots,
    botsRoot: () => botsRootFolder(),
    stagingRoot: join(getProfileUserDataPath(), 'bot-imports'),
    items: () => runtime.botItems.store(),
    work: () => runtime.botWork.moveStore(),
    createAutomation: (input) => runtime.createAutomation(input),
    layLookAround: (botId, carried) =>
      runtime.lookAround.update(botId, (current) => ({
        state: withBotMoveLookAround(current, carried),
        result: undefined
      })),
    chats: {
      heldElsewhere: async (chat) => {
        const host = await requireStructuredHost(runtime)
        const holder = conversationHolder(host, chat.agent, chat.providerSessionId)
        return holder !== null && !leftByDeletedBot(runtime, holder.workspaceId)
      },
      placements: async (chat, home) => {
        const placements = await botMoveChatPlacements(runtime, chat, home, roots)
        const destinations = placements?.map(({ destination }) => destination) ?? []
        // The new bot would continue that one, which may be the owner's own.
        if (
          chat.agent === 'codex' &&
          (await codexThreadIsElsewhere(chat.providerSessionId, destinations))
        ) {
          throw new ConversationAlreadyHere(
            'another version of its conversation is already on this computer'
          )
        }
        return placements
      },
      placed: (chat, home) => layKimiIndexLine(withKimiFolderHere(chat, home, roots), home, roots),
      adopt: async (bot, sessionId, providerSessionId) => {
        const host = await requireStructuredHost(runtime)
        // The conversation itself is in place by now; only one chat's record may name it.
        const holder = conversationHolder(host, bot.agent, providerSessionId)
        if (holder && leftByDeletedBot(runtime, holder.workspaceId)) {
          await forgetChatRecord(host, holder.sessionId).catch(() => {
            throw new ConversationAlreadyHere('the chat of a deleted bot still holds it')
          })
        }
        await startBotSession(runtime, bot, {
          sessionId,
          actsFor: { actsFor: [...OWNER_ACTS_FOR] },
          resumeFrom: { providerSessionId }
        })
      },
      forget: async (sessionId) => {
        const host = await requireStructuredHost(runtime)
        if (host.deps.store.getConversation(sessionId)) {
          await closeBotSession(runtime, sessionId, 'bot-request-refused')
          await forgetChatRecord(host, sessionId)
        }
      },
      note: (input) => noteBotMoveChatJournal(runtime, input),
      ensureHome: (bot) => runtimeBotChats(runtime).ensure(bot.id, 'owner')
    }
  }
}
