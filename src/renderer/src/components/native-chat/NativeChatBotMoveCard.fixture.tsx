import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../shared/bot-types'
import type { BotMoveCard } from '../../../../shared/bots/bot-move-card'
import { NativeChatBotMoveCard } from './NativeChatBotMoveCard'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'reviewer',
    name: 'reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'fw-reviewer',
    agent: 'grok',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const moveCard: BotMoveCard = {
  kind: 'move',
  botId: 'reviewer',
  botName: 'reviewer',
  to: 'host-b',
  toName: 'host-b',
  bytes: 12 * 1024 * 1024,
  text: [
    'Move reviewer to host-b? About 12 MB: its soul, memory, skills, items and chats.',
    'reviewer becomes "reviewer (old)" here and only answers questions; the new reviewer on host-b takes over once its package is in.',
    'After the move:',
    '- Saved tool keys: paste each again on host-b.',
    '- Webhooks get new URLs and secrets on host-b; give each sender the new ones.'
  ].join('\n')
}

const channelCard: BotMoveCard = {
  kind: 'channel',
  botId: 'reviewer',
  botName: 'reviewer',
  channel: 'SSH',
  reason: 'both computers reach each other over SSH and a 1 KB test file arrived intact.',
  ready: ['Google Drive'],
  setup: ['Tailscale file sending is off', 'Google Drive is connected on host-a only'],
  text: [
    'Carry reviewer by SSH: both computers reach each other over SSH and a 1 KB test file arrived intact.',
    'Also ready: Google Drive.',
    'Needs setup: Tailscale file sending is off, Google Drive is connected on host-a only.',
    'Or copy the file yourself.'
  ].join('\n')
}

const move = {
  id: 'm1',
  peer: 'host-b',
  peerBot: 'reviewer',
  startedAt: 1
}

export const proposed = defineFixture({
  width: 560,
  setup: () => stubBots([makeBot()]),
  render: () => <NativeChatBotMoveCard card={moveCard} />
})

export const moving = defineFixture({
  width: 560,
  setup: () =>
    stubBots([
      makeBot({
        name: 'reviewer (old)',
        paused: true,
        move: { ...move, role: 'old', before: { name: 'reviewer', paused: false } }
      })
    ]),
  render: () => <NativeChatBotMoveCard card={moveCard} />
})

export const channel = defineFixture({
  width: 560,
  setup: () =>
    stubBots([
      makeBot({ paused: true, move: { ...move, role: 'moving', peer: 'host-a', step: 'channel' } })
    ]),
  render: () => <NativeChatBotMoveCard card={channelCard} />
})
