import type { AgentLaunchIntent } from '../../shared/agent-launch/contracts/agent-launch-intent'
import type { AgentSessionWireRefusal } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { structuredAgentSessionRefusalMessage } from '../native-chat/agent-session-wire/operations/structured-agent-session-refusal-message'
import type { AgentLaunchStructuredSessionRefusedError } from './agent-launch-surface-factories'
import { AgentLaunchSurfaceUnavailableError } from './agent-launch-surface-refusal'

/** A chat create refused before attach in an existing workspace started nothing: report that refusal, not an unknown outcome. */
export function launchRefusalWithoutEffects(
  error: AgentLaunchStructuredSessionRefusedError,
  targetKind: AgentLaunchIntent['target']['kind']
): Error {
  if (!error.beforeCommit || targetKind !== 'existing') {
    return error
  }
  const { refusal } = error
  const message = structuredAgentSessionRefusalMessage(refusal, null)?.message ?? error.message
  return new AgentLaunchSurfaceUnavailableError(
    `${message} (${refusalCause(refusal)})`,
    error.code,
    refusal.details ? { refusal: { code: refusal.code, details: refusal.details } } : undefined
  )
}

/** The code, then the reason and the chat that holds the conversation when the refusal names them. */
function refusalCause({ code, details }: AgentSessionWireRefusal): string {
  const owner = details && 'owner' in details ? details.owner : undefined
  return [code, details?.reason, owner && `held by chat ${owner.sessionId}`]
    .filter(Boolean)
    .join(', ')
}
