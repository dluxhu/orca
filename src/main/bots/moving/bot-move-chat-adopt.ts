// A carried chat opened on the new computer as one of the new bot's own.
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import type { Bot } from '../../../shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession } from '../bot-chat-session'
import { noteBotMoveChatJournal } from './bot-move-chat-journal-runtime'
import type { BotMoveChat } from './bot-move-chats'

export async function adoptBotMoveChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chat: BotMoveChat,
  input: { staging: string; sessionId: string; source: string; home: string; moveId: string }
): Promise<void> {
  await startBotSession(runtime, bot, {
    sessionId: input.sessionId,
    actsFor: { actsFor: [...OWNER_ACTS_FOR] },
    resumeFrom: { providerSessionId: chat.providerSessionId }
  })
  await noteBotMoveChatJournal(runtime, { ...input, oldSessionId: chat.sessionId })
}
