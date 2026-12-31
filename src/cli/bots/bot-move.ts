// `orca bot move`: anyone proposes moving a bot to a paired computer (the owner confirms on the card
// it leaves); the moving bots run the rest of their steps from their own chats.
import { resolve } from 'node:path'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

function requireCaller(): string {
  const callerSessionId = readInjectedAgentSessionId()
  if (!callerSessionId) {
    throw new RuntimeClientError('invalid_argument', "Run this from the moving bot's chat.")
  }
  return callerSessionId
}

type MoveStatus = {
  role: 'old' | 'moving'
  step: string | null
  peer: string
  peerBot: string
  channel: string | null
  outbox?: string
  inbox?: string
}

function formatStatus(status: MoveStatus): string {
  return status.role === 'old'
    ? `Moving to ${status.peer} as ${status.peerBot}. Your package goes in ${status.outbox}.`
    : [
        `Moving here from ${status.peer}, where you are ${status.peerBot}.`,
        status.step === 'channel'
          ? 'Next: agree a channel with the old bot and propose it (orca bot move propose-channel).'
          : status.step === 'carry'
            ? `Channel confirmed: ${status.channel}. Waiting for the old bot to pack and carry the package.`
            : `The package is on its way: fetch it into ${status.inbox}, then run orca bot move unpack.`
      ].join(' ')
}

type HistoryRepair = {
  chats: {
    sessionId: string
    outcome: 'change' | 'unchanged' | 'refused'
    reason?: string
    from?: number
    to?: number
    kept?: number
  }[]
  /** Chats not on this computer, by their old id; on an undo, chats here without a saved copy. */
  absent: string[]
}

function formatRepair(
  { chats, absent }: HistoryRepair,
  action: 'check' | 'apply' | 'undo'
): string {
  const count = (outcome: string) => chats.filter((chat) => chat.outcome === outcome).length
  return [
    ...chats.map((chat) => {
      switch (chat.outcome) {
        case 'change':
          return `${chat.sessionId}: ${action === 'check' ? 'would change' : 'changed'}, ${chat.from} moved rows → ${chat.to}; ${chat.kept} later rows kept`
        case 'unchanged':
          return `${chat.sessionId}: already as it should be`
        case 'refused':
          return `${chat.sessionId}: left as it is: ${chat.reason}`
      }
      return chat.sessionId
    }),
    `${count('change')} ${action === 'check' ? 'would change' : 'changed'}, ${count('unchanged')} already right, ${count('refused')} left as they are, ${absent.length} ${action === 'undo' ? 'without a saved copy' : 'not on this computer'}.`,
    ...(absent.length > 0
      ? [
          `${action === 'undo' ? 'Without a saved copy' : 'Not on this computer'}: ${absent.join(', ')}`
        ]
      : []),
    ...(action === 'check' && count('change') > 0 ? ['Nothing was changed; add --apply.'] : []),
    'When you are done, delete the history file and its key on both computers.'
  ].join('\n')
}

export const BOT_MOVE_HANDLERS: Record<string, CommandHandler> = {
  'bot move': async ({ flags, client, json }) => {
    const result = await callBots<{ message: string }>(client, 'bots.move.propose', {
      bot: getOptionalStringFlag(flags, 'bot'),
      callerSessionId: readInjectedAgentSessionId() ?? undefined,
      to: getRequiredStringFlag(flags, 'to')
    })
    printResult(result, json, (value) => value.message)
  },
  'bot move status': async ({ client, json }) => {
    const result = await callBots<MoveStatus>(client, 'bots.move.step', {
      step: 'status',
      callerSessionId: requireCaller()
    })
    printResult(result, json, formatStatus)
  },
  'bot move propose-channel': async ({ flags, client, json }) => {
    const result = await callBots<{ message: string }>(client, 'bots.move.step', {
      step: 'propose-channel',
      callerSessionId: requireCaller(),
      channel: getRequiredStringFlag(flags, 'channel'),
      reason: getRequiredStringFlag(flags, 'reason'),
      ready: getRepeatedStringFlag(flags, 'ready'),
      setup: getRepeatedStringFlag(flags, 'setup')
    })
    printResult(result, json, (value) => value.message)
  },
  'bot move pack': async ({ client, json }) => {
    const result = await callBots<{ path: string; bytes: number }>(client, 'bots.move.step', {
      step: 'pack',
      callerSessionId: requireCaller()
    })
    printResult(
      result,
      json,
      (value) =>
        `Packed (${value.bytes} bytes, encrypted): ${value.path}\nCarry this file over the agreed channel and tell the new bot where it is.`
    )
  },
  'bot move carry': async ({ client, json }) => {
    const result = await callBots<{ bytes: number }>(client, 'bots.move.step', {
      step: 'carry',
      callerSessionId: requireCaller()
    })
    printResult(
      result,
      json,
      (value) =>
        `Carried (${value.bytes} bytes) into the new bot's inbox. Tell it to run orca bot move unpack.`
    )
  },
  'bot move unpack': async ({ client, json }) => {
    const result = await callBots<{ started: string }>(client, 'bots.move.step', {
      step: 'unpack',
      callerSessionId: requireCaller()
    })
    printResult(result, json, () => 'Unpacked and started. Your first turn here says what changed.')
  },
  'bot move pack-history': async ({ flags, client, json }) => {
    const result = await callBots<{
      path: string
      keyPath: string
      bytes: number
      chats: number
      left: number
    }>(client, 'bots.move.history', { action: 'pack', bot: getRequiredStringFlag(flags, 'bot') })
    printResult(
      result,
      json,
      (value) =>
        `Packed ${value.chats} chats (${value.bytes} bytes, encrypted), ${value.left} without records to carry.\nHistory: ${value.path}\nKey: ${value.keyPath}`
    )
  },
  'bot move repair-history': async ({ flags, client, json }) => {
    const bot = getRequiredStringFlag(flags, 'bot')
    const action = flags.has('undo') ? 'undo' : flags.has('apply') ? 'apply' : 'check'
    if (action === 'undo' && (flags.has('apply') || flags.has('file'))) {
      throw new RuntimeClientError('invalid_argument', 'Use --undo alone, with --bot.')
    }
    const result = await callBots<HistoryRepair>(
      client,
      'bots.move.history',
      action === 'undo'
        ? { action, bot }
        : {
            action,
            bot,
            file: resolve(getRequiredStringFlag(flags, 'file')),
            keyFile: resolve(getRequiredStringFlag(flags, 'key-file'))
          }
    )
    printResult(result, json, (value) => formatRepair(value, action))
  }
}
