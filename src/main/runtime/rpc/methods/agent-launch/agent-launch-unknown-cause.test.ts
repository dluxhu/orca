import { closeTestJournalHostDatabases } from '../../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
/** An unknown launch outcome keeps its code and still says what refused the chat. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store-test-harness'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { RuntimeRpcFailureError } from '../../../../../cli/runtime/connection/types'
import { withCliAgentLaunchRecovery } from '../../../../../cli/agents/agent-launch-recovery'
import type { RuntimeRpcFailure } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { EVERY_AGENT_CHAT } from '../../../../../shared/native-chat/every-agent-chat.test-fixture'

const create = vi.hoisted(() => ({ refusal: { code: '', message: '' } }))
vi.mock('../structured-sessions/creation/structured-agent-session-create', () => ({
  createStructuredAgentSessionForWorktree: async () => ({ ok: false, refusal: create.refusal })
}))

const { AGENT_LAUNCH_METHODS } = await import('./agent-launch')

describe('an agent launch with an unknown outcome', () => {
  const OPERATION_ID = `${Date.now()}-000000000000000000000000000000ee`
  let directory: string
  let store: AgentSessionRecordStore

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-agent-launch-unknown-'))
    store = await openTestAgentSessionRecordStore(directory)
  })

  afterEach(async () => {
    await closeTestJournalHostDatabases()
    await rm(directory, { recursive: true, force: true })
  })

  it.each([
    {
      launch: 'a new chat',
      resume: {},
      refusal: { code: 'agent_session_conflict', message: 'Another chat holds this conversation.' }
    },
    {
      launch: 'a resume that the commit refuses',
      resume: { resumeFrom: { providerSessionId: 'claude-session-1' } },
      refusal: {
        code: 'structured_agent_session_unsupported',
        message: 'Orca cannot open this conversation as a chat.'
      }
    }
  ])('keeps the unknown code and names the refusal of $launch', async ({ resume, refusal }) => {
    create.refusal = refusal
    const parts = {
      browser: {
        browserRpcRouting: {
          routeToClientPages: async () => ({ handled: false }),
          routeToDesktopBridge: async () => ({ handled: false })
        }
      },
      host: {
        getRuntimeId: () => 'runtime-1',
        requireStore: () => ({ getSettings: () => ({ nativeChatProviders: EVERY_AGENT_CHAT }) }),
        openAgentSessionRecordStore: async () => store,
        openedAgentSessionRecordStore: () => store
      },
      catalog: {
        showTerminalWorkspaceLaunchScope: async () => ({
          id: 'wt-7',
          path: '/tmp/wt-7',
          connectionId: null,
          repo: null,
          folderWorkspace: null
        })
      },
      layout: { answerLayoutWrite: async (run: () => Promise<object>) => run() },
      tabs: { callerTabLists: { holderOf: async () => null } },
      chatHost: {
        ensureStructuredAgentSessionHost: async () => {},
        getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
      }
    }
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat launch into an existing workspace reads only these runtime parts.
      runtime: { parts } as unknown as OrcaRuntimeService,
      methods: AGENT_LAUNCH_METHODS
    })
    const response = await dispatcher.dispatch({
      id: 'request-1',
      authToken: 'token',
      method: 'agent.launchReplay',
      params: {
        agent: 'claude',
        target: { kind: 'existing', worktree: 'id:wt-7' },
        surface: 'chat',
        ...resume,
        operationId: OPERATION_ID
      }
    })

    expect(response).toMatchObject({
      ok: false,
      error: { code: 'agent_session_operation_unknown' }
    })
    expect(JSON.stringify(response)).toContain(refusal.code)
    expect(JSON.stringify(response)).not.toContain(refusal.message)
    // The CLI keeps the unknown outcome and prints the host's text as its cause.
    const cli = await withCliAgentLaunchRecovery(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch answered ok: false, checked above.
      Promise.reject(new RuntimeRpcFailureError(response as RuntimeRpcFailure)),
      { operationId: OPERATION_ID, params: {} }
    ).catch((caught: unknown) => caught)
    expect(cli).toMatchObject({
      code: 'agent_session_operation_unknown',
      data: { cause: expect.stringContaining(refusal.code) }
    })
    expect(
      store.listOperationRows().find((row) => row.operationId === OPERATION_ID)?.outcome?.status
    ).toBe('unknown')
  })
})
