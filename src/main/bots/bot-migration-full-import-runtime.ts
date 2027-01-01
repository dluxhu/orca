// A full import on this runtime: its bots, stores, agents' conversation folders and chat host.
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { listStructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { findConflictingStructuredAdoption } from '../native-chat/conversation-adoption/structured-agent-session-history-adoption'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeBotSession, runtimeBotChats } from './chats/bot-chat-session'
import { botsRootFolder } from './workspaces/bot-home'
import { ConversationAlreadyHere } from './bot-migration-full-chat'
import { withKimiFolderHere } from './bot-migration-full-check'
import { codexThreadIsElsewhere } from './bot-migration-full-codex'
import type { BotFullImportDeps } from './bot-migration-full-import'
import { requireStructuredHost } from './hosts/bot-structured-host'
import { adoptBotMoveChat } from './moving/bot-move-chat-adopt'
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
  const folders = runtime.parts.host.requireStore().getFolderWorkspaces?.()
  return (
    scope?.type === 'folder' &&
    folders !== undefined &&
    !folders.some((folder) => folder.id === scope.folderWorkspaceId)
  )
}

export function botFullImportDeps(runtime: OrcaRuntimeService): BotFullImportDeps {
  const roots = botMoveChatRootsHere()
  return {
    bots: runtime.parts.bots.records,
    botsRoot: () => botsRootFolder(),
    stagingRoot: join(getProfileUserDataPath(), 'bot-imports'),
    items: () => runtime.parts.bots.botItems.store(),
    work: () => runtime.parts.bots.botWork.moveStore(),
    createAutomation: (input) => runtime.parts.commands.automations.create(input),
    layLookAround: (botId, carried) =>
      runtime.parts.bots.lookAround.update(botId, (current) => ({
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
      adopt: async (bot, chat, to) => {
        const host = await requireStructuredHost(runtime)
        // The conversation itself is in place by now; only one chat's record may name it.
        const holder = conversationHolder(host, bot.agent, chat.providerSessionId)
        if (holder && leftByDeletedBot(runtime, holder.workspaceId)) {
          await forgetChatRecord(host, holder.sessionId).catch(() => {
            throw new ConversationAlreadyHere('the chat of a deleted bot still holds it')
          })
        }
        await adoptBotMoveChat(runtime, bot, chat, to)
      },
      forget: async (sessionId) => {
        const host = await requireStructuredHost(runtime)
        if (host.deps.store.getConversation(sessionId)) {
          await closeBotSession(runtime, sessionId, 'bot-request-refused')
          await forgetChatRecord(host, sessionId)
        }
      },
      ensureHome: (bot) => runtimeBotChats(runtime).ensure(bot.id, 'owner')
    }
  }
}
