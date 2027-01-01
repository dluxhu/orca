import { AgentLaunchSurfaceUnavailableError } from '../../../../agent-launch/agent-launch-surface-refusal'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { isDefinitiveAgentSessionCreateRefusal } from '../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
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

/** The create proved it changed nothing: refused before attach, or it carries the attempt proof. */
export function createRefusedBeforeCommit({ beforeCommit, refusal }: CreateRefusal): boolean {
  return beforeCommit === true || refusal.createAttemptRefusedBeforeCommit === true
}
