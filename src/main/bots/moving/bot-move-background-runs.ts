// A package packed before a bot's runs stayed behind holds its Look around and Tidy-up runs among
// its chats, unmarked: each is known by the prompt Orca opened it with.
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GROK_CHAT_HISTORY_FILE } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { kimiPrimaryAgentWirePath } from '../../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { TRANSCRIPT_DECODERS } from '../../native-chat/agent-session-journal/history-import/journal-legacy-transcript-stream'
import {
  nativeChatDecodedMessages,
  type NativeChatLineDecoder
} from '../../native-chat/transcript-decoding/transcript-decoded-line'
import { decodeDroidTranscriptLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-droid'
import { decodeKimiWireLine } from '../../native-chat/transcript-decoding/transcript-line-decoders-kimi'
import { readTranscriptLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { LOOK_AROUND_PROMPT_OPENING } from '../look-around/bot-look-around-prompt'
import { TIDY_UP_PROMPT_OPENING } from '../soul-memory/bot-memory-tidy-up'
import { botMoveCodexRolloutPath } from './bot-move-codex-chats'
import {
  botMoveGrokSessionPath,
  botMoveTranscriptPath,
  type BotMoveChat,
  type BotMoveChatAgent
} from './bot-move-chats'

const DECODERS: Record<BotMoveChatAgent, NativeChatLineDecoder> = {
  claude: TRANSCRIPT_DECODERS.claude,
  codex: TRANSCRIPT_DECODERS.codex,
  grok: TRANSCRIPT_DECODERS.grok,
  omp: TRANSCRIPT_DECODERS.omp,
  pi: TRANSCRIPT_DECODERS.omp,
  droid: (line) => decodeDroidTranscriptLine(line)?.message ?? null,
  kimi: (line) => decodeKimiWireLine(line)?.message ?? null
}

type CarriedChat = Pick<BotMoveChat, 'sessionId' | 'agent' | 'codexRollouts'>

/** The file in the opened package that holds the chat's messages. */
async function carriedTranscript(staging: string, chat: CarriedChat): Promise<string | null> {
  if (chat.agent === 'codex') {
    const own = chat.codexRollouts?.[0]
    return own ? join(staging, botMoveCodexRolloutPath(chat, own)) : null
  }
  const session = join(staging, botMoveGrokSessionPath(chat))
  if (chat.agent === 'grok') {
    return join(session, GROK_CHAT_HISTORY_FILE)
  }
  if (chat.agent === 'kimi') {
    const state = join(session, 'state.json')
    return kimiPrimaryAgentWirePath(state, parseJsonObject(await readFile(state, 'utf8')))
  }
  return join(staging, botMoveTranscriptPath(chat))
}

function opensRun(text: string): boolean {
  return [LOOK_AROUND_PROMPT_OPENING, TIDY_UP_PROMPT_OPENING].some((opening) =>
    `\n${text}`.includes(`\n${opening}`)
  )
}

/** Whether a carried chat is one of the old bot's runs; one that can't be read is a chat. */
export async function isCarriedBackgroundRun(staging: string, chat: CarriedChat): Promise<boolean> {
  try {
    const path = await carriedTranscript(staging, chat)
    if (!path) {
      return false
    }
    const file = createReadStream(path)
    const stream = isZstdTranscriptPath(path) ? zstdTranscriptStream(file) : file
    for await (const line of readTranscriptLines(stream)) {
      for (const message of nativeChatDecodedMessages(DECODERS[chat.agent](line, ''))) {
        // The agent has answered: a later message quoting the prompt makes no run.
        if (message.role === 'assistant') {
          return false
        }
        if (
          message.role === 'user' &&
          message.blocks.some((block) => block.type === 'text' && opensRun(block.text))
        ) {
          return true
        }
      }
    }
  } catch (error) {
    console.warn('[bots] a moved chat’s opening couldn’t be read; it stays a chat:', error)
  }
  return false
}
