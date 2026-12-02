import type { AgentSessionRemoteControlState } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-remote-control-params'
import { ClaudeControlRequestError } from '../sdk-transport/claude-agent-sdk-control-requests'
import { claudeRecord, claudeText } from './journal/claude-structured-item-translation'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from './claude-structured-session-state'

/** The user's setting: turn on Remote Control when a new chat starts. */
export type ClaudeRemoteControlDeps = { remoteControlForNewChats?: () => boolean }
/** The Claude adapter's deps, with the Remote Control setting. */
export type ClaudeAdapterDeps = ClaudeStructuredSessionAdapterDeps & ClaudeRemoteControlDeps
/** Set only while the CLI confirms Remote Control is on for the session's process. */
const remoteControlOn = new WeakMap<ClaudeSession, { sessionUrl: string | null }>()
/** Replay uuids already settled or shown; see `rememberClaudeReplayUuid`. */
const seenReplayUuids = new WeakMap<ClaudeSession, Set<string>>()

/** The user's own `remoteControlAtStartup`; an org or rollout default alone asks for a notice Orca does not show. */
export function claudeRemoteControlAutoEnable(initialization: unknown): boolean {
  const reply = claudeRecord(initialization)
  return (
    reply?.remote_control_auto_enable === true && reply.remote_control_auto_on_by_default !== true
  )
}

/** A bridge the CLI reports failed is off: never show a stale "on". */
export function observeClaudeBridgeState(
  session: ClaudeSession,
  message: Record<string, unknown>
): void {
  if (
    message.type === 'system' &&
    message.subtype === 'bridge_state' &&
    (message.state === 'failed' || message.state === 'policy_disabled')
  ) {
    remoteControlOn.delete(session)
  }
}

// shortcut: remembers only the last 256 replay uuids, so an older re-echo shows again; keep more if the CLI re-echoes older prompts.
const REMEMBERED_REPLAY_UUIDS = 256

/** Replays a send settled or a prompt row showed, so a repeated echo adds no second prompt row. */
export function rememberClaudeReplayUuid(session: ClaudeSession, uuid: string): void {
  const seen = seenReplayUuids.get(session) ?? new Set<string>()
  seenReplayUuids.set(session, seen)
  seen.add(uuid)
  const [oldest] = seen
  if (seen.size > REMEMBERED_REPLAY_UUIDS && oldest !== undefined) {
    seen.delete(oldest)
  }
}

/** An echo of a prompt sent through Remote Control, not one Orca sent or the CLI wrote itself. */
export function isClaudeRemotePrompt(
  session: ClaudeSession,
  message: Record<string, unknown>
): boolean {
  const origin = claudeRecord(message.origin)?.kind
  return (
    remoteControlOn.has(session) &&
    message.isReplay === true &&
    origin !== 'peer' &&
    origin !== 'channel' &&
    typeof message.uuid === 'string' &&
    seenReplayUuids.get(session)?.has(message.uuid) !== true
  )
}

/**
 * Remote Control per chat. The user's latest choice is recorded before any request goes out; a CLI
 * answer only confirms its own request, and only while that request is the session's latest.
 */
export class ClaudeRemoteControl {
  /** What each chat should be, across its process restarts until the app quits. */
  private readonly intents = new Map<string, boolean>()
  /** The bridge session to reattach to on the next Turn On or restart. */
  private readonly bridges = new Map<string, string>()
  private readonly latest = new WeakMap<ClaudeSession, number>()
  private requests = 0

  constructor(
    private readonly sessions: ReadonlyMap<string, ClaudeSession>,
    // A getter, so the adapter can make this before its own deps are set.
    private readonly deps: () => Pick<
      ClaudeStructuredSessionAdapterDeps,
      'requestTimeoutMs' | 'logger'
    > &
      ClaudeRemoteControlDeps
  ) {}

  /** The adapter's `remoteControl`: reads the state, or turns Remote Control on or off. */
  readonly control = (input: { sessionId: string; enabled?: boolean }) =>
    input.enabled === undefined
      ? Promise.resolve(this.state(input.sessionId))
      : this.set(input.sessionId, input.enabled)

  /** The adapter's `turnOnRemoteControlAtOpen`. */
  readonly atOpen = (input: { sessionId: string; forget?: true }) =>
    this.turnOnAtOpen(input.sessionId, input.forget)

  /** A chat on Remote Control must stay reachable from claude.ai, so the idle stop leaves it running. */
  readonly confirmIdle = (sessionId: string) => {
    const session = this.sessions.get(sessionId)
    return session && remoteControlOn.has(session) ? Promise.resolve('busy' as const) : undefined
  }

  /** The open hook of one chat: it turns Remote Control on when the chat or the setting asks. */
  readonly afterOpen =
    (sessionId: string) =>
    (session: ClaudeSession, initialization: unknown, newConversation: boolean): void =>
      this.opened(session, sessionId, initialization, newConversation)

  state(sessionId: string): AgentSessionRemoteControlState | null {
    const session = this.sessions.get(sessionId)
    if (!session?.connection.setRemoteControl) {
      return null
    }
    return {
      enabled: remoteControlOn.has(session),
      sessionUrl: remoteControlOn.get(session)?.sessionUrl ?? null
    }
  }

  async set(sessionId: string, enabled: boolean): Promise<AgentSessionRemoteControlState | null> {
    this.intents.set(sessionId, enabled)
    if (!enabled) {
      this.bridges.delete(sessionId)
    }
    const session = this.sessions.get(sessionId)
    if (session) {
      await this.request(session, sessionId, enabled)
    }
    return this.state(sessionId)
  }

  /** Records Remote Control on for a chat that has not opened yet, or forgets that record; a
   *  running chat is left as it is. */
  turnOnAtOpen(sessionId: string, forget?: true): true {
    if (this.sessions.has(sessionId)) {
      return true
    }
    if (forget) {
      this.intents.delete(sessionId)
    } else {
      this.intents.set(sessionId, true)
    }
    return true
  }

  opened(
    session: ClaudeSession,
    sessionId: string,
    initialization: unknown,
    newConversation: boolean
  ): void {
    // A choice made in this chat outranks the setting and the CLI's auto-connect.
    const on =
      this.intents.get(sessionId) ??
      ((newConversation && this.deps().remoteControlForNewChats?.() === true) ||
        claudeRemoteControlAutoEnable(initialization))
    if (!on) {
      return
    }
    this.intents.set(sessionId, true)
    // The chat works without Remote Control; a refusal only leaves it off.
    void this.request(session, sessionId, true).catch((error: unknown) => {
      if (!session.connection.closed) {
        this.deps().logger?.warn('turning on Claude Remote Control failed', {
          scope: 'claude-remote-control',
          sessionId,
          error
        })
      }
    })
  }

  private async request(
    session: ClaudeSession,
    sessionId: string,
    enabled: boolean
  ): Promise<void> {
    const set = session.connection.setRemoteControl
    if (!set) {
      throw new ClaudeControlRequestError('remote_control', 'this SDK exposes no remote_control')
    }
    const request = ++this.requests
    this.latest.set(session, request)
    const current = (): boolean =>
      this.latest.get(session) === request && this.sessions.get(sessionId) === session
    const reattachSessionId = enabled ? this.bridges.get(sessionId) : undefined
    let reply: Record<string, unknown> | null
    try {
      reply = claudeRecord(
        await set(enabled, {
          ...(this.deps().requestTimeoutMs === undefined
            ? {}
            : { timeoutMs: this.deps().requestTimeoutMs }),
          ...(reattachSessionId ? { reattachSessionId } : {})
        })
      )
    } catch (error) {
      // A newer choice owns the state; this failure does not concern the user.
      if (!current()) {
        return
      }
      remoteControlOn.delete(session)
      throw error
    }
    if (!current()) {
      return
    }
    if (!enabled) {
      remoteControlOn.delete(session)
      return
    }
    remoteControlOn.set(session, { sessionUrl: claudeText(reply?.session_url) })
    const bridge = claudeText(reply?.bridge_session_id)
    if (bridge) {
      this.bridges.set(sessionId, bridge)
    }
  }
}
