import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  BotMoveAutomationsSchema,
  botMoveAutomationTarget,
  botMoveAutomations
} from './bot-move-automations'
import { BotMoveStateSchema } from './bot-move-target-schemas'

function automation(fields: Partial<Automation>): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
  return {
    name: 'Digest',
    prompt: 'Sum up the day',
    rrule: 'FREQ=DAILY;BYHOUR=9',
    timezone: 'Europe/Budapest',
    bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
    ...fields
  } as Automation
}

describe('a moved bot’s automations', () => {
  it('carries the scheduled ones, names the event ones, and leaves waits and other bots’', () => {
    const { carried, eventNames } = botMoveAutomations(
      [
        automation({
          timezoneExplicit: true,
          precheck: { command: 'test -f go', timeoutSeconds: 5 },
          extraAgentArgs: '--verbose',
          missedRunGraceMinutes: 30
        }),
        automation({
          name: 'In chat',
          bot: {
            botId: 'b1',
            runsIn: 'chat',
            chat: { sessionId: 'old-chat' },
            resultsTo: { channel: 'C1', label: '#ops' },
            letBotReact: false
          }
        }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        automation({ name: 'On PR', on: [{ source: 'github', event: 'pr_opened' }] as never }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        automation({ name: 'Wait', once: { by: 1 } as never }),
        automation({ name: 'Other bot', bot: { botId: 'b2', runsIn: 'new', resultsTo: 'chat' } })
      ],
      'b1'
    )
    expect(eventNames).toEqual(['On PR'])
    expect(carried).toEqual([
      {
        name: 'Digest',
        prompt: 'Sum up the day',
        rrule: 'FREQ=DAILY;BYHOUR=9',
        timezone: 'Europe/Budapest',
        runsIn: 'new',
        resultsTo: 'chat',
        precheck: { command: 'test -f go', timeoutSeconds: 5 },
        extraAgentArgs: '--verbose',
        missedRunGraceMinutes: 30
      },
      {
        name: 'In chat',
        prompt: 'Sum up the day',
        rrule: 'FREQ=DAILY;BYHOUR=9',
        runsIn: 'chat',
        chatSessionId: 'old-chat',
        resultsTo: { channel: 'C1', label: '#ops' },
        letBotReact: false
      }
    ])
    // What the package holds reads back the same.
    expect(BotMoveAutomationsSchema.parse(JSON.parse(JSON.stringify(carried)))).toEqual(carried)

    expect(botMoveAutomationTarget(carried[1]!, 'new-bot', { 'old-chat': 'new-chat' })).toEqual({
      botId: 'new-bot',
      runsIn: 'chat',
      chat: { sessionId: 'new-chat' },
      resultsTo: { channel: 'C1', label: '#ops' },
      letBotReact: false
    })
    // A chat that didn't move: the run goes to the Home Chat.
    expect(botMoveAutomationTarget(carried[1]!, 'new-bot', {}).chat).toBeUndefined()
  })

  it('reads back an unpack record that wrote Codex and Droid chats', () => {
    const written = ['claude', 'grok', 'codex', 'droid'].map((agent) => ({
      agent,
      temp: '/t',
      destination: '/d'
    }))
    const state = BotMoveStateSchema.parse({
      moveId: 'm',
      botId: 'b',
      sourceDevice: null,
      oldBotId: 'o',
      oldBotName: 'o (old)',
      sourceName: 'host-a',
      unpacking: {
        homeChat: null,
        chats: [],
        written,
        itemUids: [],
        workIds: [],
        automationIds: ['a1']
      }
    })
    expect(state.unpacking?.written.map((entry) => entry.agent)).toEqual([
      'claude',
      'grok',
      'codex',
      'droid'
    ])
  })
})
