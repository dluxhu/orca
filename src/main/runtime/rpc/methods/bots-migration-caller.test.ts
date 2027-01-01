import { afterEach, expect, it } from 'vitest'
import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BOT_MIGRATION_METHOD_NAMES } from '../../../../shared/bots/bot-migration-full'
import {
  asRuntime,
  asStub,
  HOME_FOLDER_ID,
  makeBot
} from '../../../bots/chats/bot-finished-chat-close.test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { needsOrchestrationCallerResolution } from '../orchestration/callers/orchestration-session-caller'
import { BOT_MIGRATION_METHODS, refuseBotChatCaller } from './bots-migration'
import { BOT_MIGRATION_FULL_METHODS } from './bots-migration-full'

const CHAT = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2100')
const OWNER_CHAT = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c2199')

afterEach(() => setStructuredAgentSessionHost(null))

it('the host learns the chat behind every bot export and import call', () => {
  const methods = [...BOT_MIGRATION_METHODS, ...BOT_MIGRATION_FULL_METHODS].map(({ name }) => name)
  expect([...BOT_MIGRATION_METHOD_NAMES].sort()).toEqual(methods.sort())
  for (const method of methods) {
    expect(
      needsOrchestrationCallerResolution(
        {
          id: '1',
          authToken: 'token',
          method,
          params: {},
          orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
        },
        undefined
      )
    ).toBe(true)
  }
})

it("refuses a bot's own chat and lets another chat through", () => {
  const home = { location: { workspaceId: folderWorkspaceKey(HOME_FOLDER_ID) } }
  setStructuredAgentSessionHost(
    asStub<StructuredAgentSessionHost>({
      deps: { store: { getConversation: (id: string) => (id === CHAT ? home : null) } }
    })
  )
  const runtime = asRuntime({
    parts: {
      bots: {
        records: { enabled: () => true, list: () => [makeBot()] },
        lookAround: { botOfLook: () => null }
      }
    }
  })
  const from = (sessionId: OrcaSessionId) =>
    refuseBotChatCaller(
      {
        runtime,
        orchestrationCaller: {
          address: sessionId,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: sessionId,
          sessionId,
          workspaceId: 'w'
        }
      },
      'Not from a bot chat.'
    )
  expect(() => from(CHAT)).toThrow('Not from a bot chat.')
  expect(() => from(OWNER_CHAT)).not.toThrow()
})
