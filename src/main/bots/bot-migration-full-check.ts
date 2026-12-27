// What a full export may ask of this computer beyond the shape of its records. Checked without trusting
// the file: its key is optional, so anyone may have edited it.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AutomationCreate } from '../../shared/rpc-contract/automations/automation-params'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { kimiPrimaryAgentWirePath } from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import {
  isZstdTranscriptPath,
  ZstdTranscriptSizeLimitError
} from '../native-chat/transcript-streaming/transcript-zstd-decompression'
import { historyStream } from './bot-migration-full-codex'
import { botMoveAutomationInput, type BotMoveAutomation } from './moving/bot-move-automations'
import {
  botMoveChatDestination,
  botMoveGrokSessionPath,
  type BotMoveChat,
  type BotMoveChatRoots
} from './moving/bot-move-chats'
import { botMovePackageRoleOf, type BotMovePackageManifest } from './moving/bot-move-package'

/** What is read whole while a chat is placed: a JSON file, or one line of its history. */
const MAX_CHAT_PIECE_BYTES = 32 * 1024 * 1024

async function hasLongLine(path: string): Promise<boolean> {
  let line = 0
  for await (const chunk of historyStream(path)) {
    const bytes: Buffer = chunk
    const first = bytes.indexOf(10)
    if (line + (first === -1 ? bytes.length : first) > MAX_CHAT_PIECE_BYTES) {
      return true
    }
    // A chunk is far below the limit, so only its first and last lines count.
    line = first === -1 ? line + bytes.length : bytes.length - bytes.lastIndexOf(10) - 1
  }
  return false
}

/** Why a carried chat can't come in; null when it can. */
export async function fullExportChatProblem(
  chat: BotMoveChat,
  from: { agent: string; staging: string; manifest: Pick<BotMovePackageManifest, 'files'> }
): Promise<string | null> {
  if (chat.agent !== from.agent) {
    return `it is on ${chat.agent}, not on the bot's own agent`
  }
  const names = [chat.sessionId, chat.providerSessionId, ...(chat.fileName ? [chat.fileName] : [])]
  // Their ids and names become file names here, on any system.
  if (names.some((name) => botMovePackageRoleOf(`chat/${name}`) === null)) {
    return 'its name does not work on every system'
  }
  if (
    chat.codexRollouts?.some((path) =>
      path.replace(/\.jsonl(?:\.zst)?$/, '').endsWith(`-${chat.providerSessionId}`)
    ) === false
  ) {
    return 'its conversation is not in the file'
  }
  const files = from.manifest.files.filter((file) =>
    file.path.startsWith(`chat/${chat.sessionId}/`)
  )
  for (const { path, size } of files) {
    const at = join(from.staging, ...path.split('/'))
    const long = isZstdTranscriptPath(path)
      ? // A damaged one is read as far as it goes; one without an end would fill the memory.
        await hasLongLine(at).catch((error) => error instanceof ZstdTranscriptSizeLimitError)
      : size > MAX_CHAT_PIECE_BYTES &&
        (path.endsWith('.json') || (path.endsWith('.jsonl') && (await hasLongLine(at))))
    if (long) {
      return 'its conversation holds an entry over 32 MiB'
    }
  }
  if (chat.agent === 'kimi') {
    const session = join(from.staging, botMoveGrokSessionPath(chat))
    const state = join(session, 'state.json')
    const text = await readFile(state, 'utf8').catch(() => '')
    // Its state names the agent whose folder holds the history, and the import reads that.
    if (
      !isDescendantOrEqualExact(kimiPrimaryAgentWirePath(state, parseJsonObject(text)), session)
    ) {
      return 'its conversation is not in the file'
    }
  }
  return null
}

// Kimi's own line is a few short fields, and every chat's lines are read as one file.
const MAX_KIMI_INDEX_CHARS = 4096

/** The carried index line names the session's folder on the old computer, or whatever the file says. */
export function withKimiFolderHere(
  chat: BotMoveChat,
  home: string,
  roots: BotMoveChatRoots
): BotMoveChat {
  const { kimiIndex } = chat
  const small = JSON.stringify(kimiIndex ?? {}).length <= MAX_KIMI_INDEX_CHARS
  return kimiIndex
    ? {
        ...chat,
        kimiIndex: {
          ...(small ? kimiIndex : {}),
          sessionDir: botMoveChatDestination(chat, home, roots)
        }
      }
    : chat
}

/** Why Orca would refuse the automation from anyone else who asks for it; null when it wouldn't. */
export function fullExportAutomationProblem(
  automation: BotMoveAutomation,
  bot: Parameters<typeof botMoveAutomationInput>[1]['bot']
): string | null {
  const asked = AutomationCreate.safeParse(
    botMoveAutomationInput(automation, { bot, moveId: 'check', index: 0, chatIds: {} })
  )
  return asked.success ? null : (asked.error.issues[0]?.message ?? 'Orca refuses it')
}
