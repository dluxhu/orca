import type { RpcContext } from '../../core'
import {
  AgentLaunchStructuredSessionRefusedError,
  type AgentLaunchStructuredSurface
} from '../../../../agent-launch/agent-launch-surface-factories'
import { AgentLaunchSessionAlreadyExistsError } from '../../../../../shared/agent-launch/contracts/agent-launch-session-already-exists'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionAdapter } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  createRefusedBeforeCommit,
  forgetRemoteControlAtOpen,
  type CreateRefusal
} from './agent-launch-remote-control-open'
import { openReleasedHolder } from './agent-launch-resume-holder'

/** A refused create opens the released chat that already holds the conversation, or throws. */
export async function answerRefusedCreate(
  context: RpcContext,
  created: CreateRefusal,
  launch: {
    /** Lazy: a refusal from before attach has no host yet. */
    adapter: () => StructuredAgentSessionAdapter
    sessionId: string
    callerNamedSession: boolean
    resumeFrom?: { providerSessionId: string }
    /** The launch names a model or other options, which reopening the holding chat would drop. */
    picksOptions: boolean
    worktreeId: string
    agent: StructuredAgentId
    remoteControl?: true
    activate: boolean
  }
): Promise<AgentLaunchStructuredSurface> {
  const { refusal } = created
  const beforeCommit = createRefusedBeforeCommit(created)
  if (launch.remoteControl) {
    forgetRemoteControlAtOpen(launch.adapter(), created, launch.sessionId, launch.agent)
  }
  const holder =
    launch.resumeFrom && !launch.picksOptions
      ? await openReleasedHolder(context, refusal, {
          ...launch,
          beforeCommit,
          providerSessionId: launch.resumeFrom.providerSessionId
        })
      : null
  if (holder) {
    return holder
  }
  // A caller-named session conflict must surface to that caller, never downgrade to terminal.
  if (launch.callerNamedSession && refusal.code === 'agent_session_conflict') {
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  throw new AgentLaunchStructuredSessionRefusedError(
    refusal.code,
    refusal.message,
    beforeCommit,
    refusal.details
  )
}
