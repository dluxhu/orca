// The router's Remote Control routing; here so structured-agent-session-adapter-router.ts stays under max-lines.
import type { StructuredAgentSessionAdapter as Adapter } from './structured-agent-session-adapter'
import { StructuredAgentSessionAdapterRouter } from './structured-agent-session-adapter-router'

export class StructuredAgentSessionAdapterRouterWithRemoteControl extends StructuredAgentSessionAdapterRouter {
  /** Routed by agent: the chat has no live owner before it opens. */
  turnOnRemoteControlAtOpen: NonNullable<Adapter['turnOnRemoteControlAtOpen']> = (input) =>
    this.agents.registration(input.agent)?.adapter.turnOnRemoteControlAtOpen?.(input) ?? false

  remoteControl: NonNullable<Adapter['remoteControl']> = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.remoteControl?.(input) ?? Promise.resolve(null)
}
