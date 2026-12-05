// `orca bot move`: anyone proposes moving a bot to a paired computer (the owner confirms on the card
// it leaves); the moving bots run the rest of their steps from their own chats.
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
  }
}
