// Which chat owns a task that has a draft. The draft names only its bot and task, so each such task
// is read once, and again when its host says it changed.
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { botItemsNoticeParts } from '#shared/bots/items/bot-items-notice-parts'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { botItemLastRead, showBotItem } from '@/components/bots/items/list/use-bot-items'
import type { BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

/** `pane`: the owning chat's; undefined until read, null for a deleted task. */
type ItemChat = { bot: BotRef; uid: string; pane?: string | null; reading: boolean }

function parseBotKey(key: string): BotRef | null {
  const split = key.indexOf('\0')
  const host = parseExecutionHostId(key.slice(0, split))
  return host ? { hostId: host.id, id: key.slice(split + 1) } : null
}

export function createDraftItemChats(changed: () => void) {
  const chats = new Map<string, ItemChat>()
  let stop: (() => void) | null = null

  const settle = (chat: ItemChat, pane: string | null): void => {
    if (chat.pane !== pane) {
      chat.pane = pane
      changed()
    }
  }
  const read = (chat: ItemChat): void => {
    if (chat.reading) {
      return
    }
    chat.reading = true
    showBotItem(chat.bot, chat.uid, { newest: true })
      .then(
        ({ item }) => settle(chat, chatPaneKey(item.chat.id)),
        (error: unknown) => {
          // Any other failure leaves the bot marked, until its host next reports a change.
          if (error instanceof RuntimeRpcCallError && error.code === 'not_found') {
            settle(chat, null)
          }
        }
      )
      .finally(() => {
        chat.reading = false
      })
  }
  return {
    start(): void {
      stop = onBotsChanged(
        (hostId, scope) => {
          for (const chat of chats.values()) {
            if (chat.bot.hostId !== hostId) {
              continue
            }
            const uids = botItemsNoticeParts(scope, chat.bot.id)
            if (uids ? uids.includes(chat.uid) : chat.pane === undefined) {
              read(chat)
            }
          }
        },
        undefined,
        { kinds: ['items'] }
      )
    },
    stop(): void {
      stop?.()
      stop = null
      chats.clear()
    },
    paneOf(botKey: string, uid: string): string | null | undefined {
      const key = `${botKey}:${uid}`
      let chat = chats.get(key)
      if (!chat) {
        const bot = parseBotKey(botKey)
        if (!bot) {
          return undefined
        }
        const known = botItemLastRead(bot, uid)
        chat = { bot, uid, pane: known ? chatPaneKey(known.chat.id) : undefined, reading: false }
        chats.set(key, chat)
        if (!known) {
          read(chat)
        }
      }
      return chat.pane
    }
  }
}
