import { afterEach, expect, it } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_MIGRATION_METHOD_NAMES } from '../../../../shared/bots/bot-migration-full'
import {
  asRuntime,
  HOME_FOLDER_ID,
  makeBot
} from '../../../bots/bot-finished-chat-close.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { needsOrchestrationCallerResolution } from '../orchestration/callers/orchestration-session-caller'
import { BOT_MIGRATION_METHODS, refuseBotChatCaller } from './bots-migration'
import { BOT_MIGRATION_FULL_METHODS } from './bots-migration-full'

const CHAT = '3f0f6c2e-6f0b-4c43-9a53-0f4b8b1c2d3e'

afterEach(() => setStructuredAgentSessionHost(null))

it('every bot export and import call names the chat it comes from, which the host resolves', () => {
  const methods = [...BOT_MIGRATION_METHODS, ...BOT_MIGRATION_FULL_METHODS].map(({ name }) => name)
  expect([...BOT_MIGRATION_METHOD_NAMES].sort()).toEqual(methods.sort())
  const evidence = new OrchestrationRequestEvidence({ [ORCA_AGENT_SESSION_ID_ENV]: CHAT })
  for (const method of methods) {
    const envelope = evidence.envelopeFor(method, {
      remote: false,
      mutation: true,
      requestId: undefined
    })
    expect(envelope).toEqual({ orchestrationCompatibilityEvidence: { agentSessionId: CHAT } })
    expect(
      needsOrchestrationCallerResolution({ id: '1', method, params: {}, ...envelope }, undefined)
    ).toBe(true)
  }
})

it("refuses a bot's own chat and lets another chat through", () => {
  const home = { location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) } }
  setStructuredAgentSessionHost({
    deps: { store: { getConversation: (id: string) => (id === CHAT ? home : null) } }
  } as unknown as StructuredAgentSessionHost)
  const runtime = asRuntime({
    bots: { enabled: () => true, list: () => [makeBot()] },
    lookAround: { botOfLook: () => null }
  })
  const from = (sessionId: string) =>
    refuseBotChatCaller(
      {
        runtime,
        orchestrationCaller: {
          sessionId,
          workspaceId: 'w',
          handle: null,
          paneKey: null,
          orcaSessionId: null
        }
      },
      'Not from a bot chat.'
    )
  expect(() => from(CHAT)).toThrow('Not from a bot chat.')
  expect(() => from('another-chat')).not.toThrow()
})
