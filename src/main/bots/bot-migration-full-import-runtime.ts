// A full import on this runtime: its bots, stores, agents' conversation folders and chat host.
import { join } from 'node:path'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { listStructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { findConflictingStructuredAdoption } from '../native-chat/conversation-adoption/structured-agent-session-history-adoption'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { closeBotSession, runtimeBotChats, startBotSession } from './bot-chat-session'
import { botsRootFolder } from './bot-home'
import type { BotFullImportDeps } from './bot-migration-full-import'
import { requireStructuredHost } from './bot-structured-host'
import { noteBotMoveChatJournal } from './moving/bot-move-chat-journal-runtime'
import {
  botMoveChatPlacements,
  botMoveChatRootsHere,
  layKimiIndexLine
} from './moving/bot-move-chat-placements'
import { withBotMoveLookAround } from './moving/bot-move-look-around'

/** Closes an adopted chat and drops its record: while that stays, no other chat can adopt it. */
async function forgetAdoptedChat(runtime: OrcaRuntimeService, sessionId: string): Promise<void> {
  const host = await requireStructuredHost(runtime)
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return
  }
  await closeBotSession(runtime, sessionId, 'bot-request-refused')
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
        return (
          findConflictingStructuredAdoption({
            agent: chat.agent,
            providerSessionId: chat.providerSessionId,
            selfSessionId: '',
            ownership: listStructuredProviderSessionOwnership(host.deps.store.listConversations())
          }) !== null
        )
      },
      placements: (chat, home) => botMoveChatPlacements(runtime, chat, home, roots),
      placed: (chat, home) => layKimiIndexLine(chat, home, roots),
      adopt: async (bot, sessionId, providerSessionId) => {
        await startBotSession(runtime, bot, {
          sessionId,
          actsFor: { actsFor: [...OWNER_ACTS_FOR] },
          resumeFrom: { providerSessionId }
        })
      },
      forget: (sessionId) => forgetAdoptedChat(runtime, sessionId),
      note: (input) => noteBotMoveChatJournal(runtime, input),
      ensureHome: (bot) => runtimeBotChats(runtime).ensure(bot.id, 'owner')
    }
  }
}
