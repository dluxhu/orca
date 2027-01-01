import type { ClaudeControlOptions, runClaudeControl } from './claude-agent-sdk-control-requests'

// shortcut: sdk.d.ts (0.3.319) omits Query.enableRemoteControl, so its runtime signature is typed here; drop it once the SDK declares it.
type ClaudeEnableRemoteControl = (
  enabled: boolean,
  name?: string,
  options?: { reattachSessionId?: string }
) => unknown

export type ClaudeRemoteControlSurface = {
  /** `remote_control`: links this chat to claude.ai and the Claude app; answers with its URL. */
  setRemoteControl?: (
    enabled: boolean,
    options?: ClaudeControlOptions & { reattachSessionId?: string }
  ) => Promise<unknown>
}

/** The query's Remote Control control; none when this CLI has none. Here so
 *  claude-agent-sdk-control-requests.ts stays under max-lines. */
export function claudeRemoteControlSurface(
  query: object,
  run: typeof runClaudeControl
): ClaudeRemoteControlSurface {
  const enable = 'enableRemoteControl' in query ? query.enableRemoteControl : null
  if (typeof enable !== 'function') {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be a function above; the SDK gives it this signature.
  const call = enable as ClaudeEnableRemoteControl
  return {
    setRemoteControl: (enabled, options) =>
      run(
        'remote_control',
        () =>
          Promise.resolve(
            call.call(
              query,
              enabled,
              undefined,
              options?.reattachSessionId
                ? { reattachSessionId: options.reattachSessionId }
                : undefined
            )
          ),
        options?.timeoutMs
      )
  }
}
