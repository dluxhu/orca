import { describe, expect, it } from 'vitest'
import { botRequestRefusal } from '../requests/bot-request-policy'
import type { Bot } from '../../../shared/bot-types'
import { applyBotUpdates } from '../../../shared/rpc-contract/bots-params'
import {
  type BotMove,
  BotMoveStateError,
  botMovedRefusalText,
  nextBotMove,
  oldBotName,
  oldBotReminderDue
} from '../../../shared/bots/bot-move'

const DAY = 24 * 60 * 60 * 1000
const old: BotMove = {
  id: 'm',
  role: 'old',
  peer: 'host-b',
  peerBot: 'reviewer',
  startedAt: 0,
  before: { name: 'reviewer', paused: false },
  packedAt: 0
}

describe('the old bot', () => {
  it('takes only questions, from its owner’s agents and the new bot', () => {
    const target = { id: 'b', name: 'reviewer (old)', paused: true, move: old }
    const refusal = (mail: {
      type: string
      senderBotId?: string
      pairedSenderBot?: string | null
    }) =>
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId: mail.senderBotId ?? null,
        toOtherChat: false,
        type: mail.type,
        pairedSenderBot: mail.pairedSenderBot ?? null
      })?.code ?? null
    expect(refusal({ type: 'question' })).toBeNull()
    expect(refusal({ type: 'question', pairedSenderBot: 'reviewer' })).toBeNull()
    expect(refusal({ type: 'handoff' })).toBe('bot_moved')
    expect(refusal({ type: 'question', senderBotId: 'other-bot' })).toBe('bot_moved')
    expect(refusal({ type: 'question', pairedSenderBot: 'someone' })).toBe('bot_moved')
    // A paired computer's agent that isn't a bot.
    expect(refusal({ type: 'question', pairedSenderBot: '' })).toBe('bot_moved')
    expect(
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId: 'x',
        toOtherChat: false,
        type: 'handoff'
      })?.message
    ).toContain('--on host-b')
  })

  it('while moving in, takes only the old bot’s questions', () => {
    const target = {
      id: 'n',
      name: 'reviewer',
      paused: true,
      move: { ...old, role: 'moving' as const, peer: 'host-a', peerBot: 'reviewer (old)' }
    }
    const code = (senderBotId: string | null, pairedSenderBot: string | null) =>
      botRequestRefusal({
        enabled: true,
        target,
        senderBotId,
        toOtherChat: false,
        type: 'question',
        pairedSenderBot
      })?.code ?? null
    expect(code(null, 'reviewer (old)')).toBeNull()
    expect(code(null, null)).toBe('bot_moved')
    expect(code('other-bot', null)).toBe('bot_moved')
  })

  it('reminds its owner after 7 quiet days, then every 7 days, until kept', () => {
    expect(oldBotReminderDue(old, 7 * DAY - 1)).toBe(false)
    expect(oldBotReminderDue(old, 7 * DAY)).toBe(true)
    const asked = nextBotMove(old, { kind: 'question', at: 5 * DAY })
    expect(oldBotReminderDue(asked, 7 * DAY)).toBe(false)
    expect(oldBotReminderDue(asked, 12 * DAY)).toBe(true)
    const reminded = nextBotMove(asked, { kind: 'reminded', at: 12 * DAY })
    expect(oldBotReminderDue(reminded, 18 * DAY)).toBe(false)
    expect(oldBotReminderDue(reminded, 19 * DAY)).toBe(true)
    expect(oldBotReminderDue(nextBotMove(reminded, { kind: 'keep' }), 100 * DAY)).toBe(false)
    // Not before its package went out: until then the move can still be cancelled.
    expect(oldBotReminderDue({ ...old, packedAt: undefined }, 100 * DAY)).toBe(false)
  })

  it('quotes its computer in the --on hint, and a move the record can’t keep is refused', () => {
    expect(botMovedRefusalText('reviewer (old)', { ...old, peer: "Joe's Mac" })).toContain(
      `--on "Joe's Mac".`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    const bot = { id: 'b', name: 'reviewer', members: [] } as unknown as Bot
    expect(applyBotUpdates(bot, { move: old }).move).toEqual(old)
    expect(() => applyBotUpdates(bot, { move: { ...old, peer: '' } })).toThrow(BotMoveStateError)
  })

  it('is named “<name> (old)” within the name limit', () => {
    expect(oldBotName('reviewer', 64)).toBe('reviewer (old)')
    const long = oldBotName('x'.repeat(64), 64)
    expect(long).toHaveLength(64)
    expect(long.endsWith(' (old)')).toBe(true)
    // An emoji at the cut is dropped whole, never half.
    expect(oldBotName(`a${'🎉'.repeat(31)}`, 64)).toBe(`a${'🎉'.repeat(28)} (old)`)
  })
})
