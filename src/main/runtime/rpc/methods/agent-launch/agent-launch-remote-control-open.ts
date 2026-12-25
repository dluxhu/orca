import { AgentLaunchSurfaceUnavailableError } from '../../../../agent-launch/agent-launch-surface-refusal'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import {
  isAgentSessionCreateAdmissionRefusal,
  isDefinitiveAgentSessionCreateRefusal
} from '../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import type { AgentSessionWireRefusal } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionAdapter } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

export type CreateRefusal = { beforeCommit?: true; refusal: AgentSessionWireRefusal }

/** Records Remote Control before the chat opens, so its first start connects as a Turn On does. */
export function turnOnRemoteControlAtOpen(
  adapter: StructuredAgentSessionAdapter,
  sessionId: string,
  agent: string
): void {
  if (!adapter.turnOnRemoteControlAtOpen?.({ sessionId, agent })) {
    throw new AgentLaunchSurfaceUnavailableError(
      `${formatAgentTypeLabel(agent)} has no Remote Control. Nothing was started.`
    )
  }
}

/** Forgets the choice only when the refusal proves that no chat exists; an unknown outcome may
 *  have created the chat, and it keeps the choice. */
export function forgetRemoteControlAtOpen(
  adapter: StructuredAgentSessionAdapter,
  created: CreateRefusal,
  sessionId: string,
  agent: string
): void {
  if (
    createRefusedBeforeCommit(created) ||
    isDefinitiveAgentSessionCreateRefusal(created.refusal.code)
  ) {
    adapter.turnOnRemoteControlAtOpen?.({ sessionId, agent, forget: true })
  }
}

/** The create proved it changed nothing: refused before commit, or an attach admission refusal
 *  that carries the attempt proof (the renderer trusts the same proof). */
export function createRefusedBeforeCommit(created: CreateRefusal): boolean {
  return (
    created.beforeCommit === true ||
    (created.refusal.createAttemptRefusedBeforeCommit === true &&
      isAgentSessionCreateAdmissionRefusal(created.refusal))
  )
}
