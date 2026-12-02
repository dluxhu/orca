import { describe, expect, it } from 'vitest'
import {
  getVersionChannel,
  isChannelSupportedOnPlatform,
  RELEASE_CHANNEL_LABELS,
  RELEASE_CHANNELS
} from './release-channel'
import { agentStateRulesChannelForAppVersion } from '../../main/runtime/agent-state-rules/agent-state-rules-live-update'
import { releaseAssetPolicyChannelForAppVersion } from '../../main/remote-policies/release-asset-policy-live-update'

// Fork patch dlux/fork-release-channel. See docs/fork/PATCHES.md.
describe('fork release channels', () => {
  it('lists only Stable', () => {
    expect(RELEASE_CHANNELS).toEqual(['stable'])
    expect(RELEASE_CHANNEL_LABELS.stable).toBe('Stable')
  })

  it('reads the channel from a fork version', () => {
    expect(getVersionChannel('1.4.259-dlux.7')).toBe('stable')
    expect(getVersionChannel('v1.4.259-dlux.12')).toBe('stable')
    // A build of the ended Nightly is not a stable build.
    expect(getVersionChannel('1.4.268-daily.202611201835-dlux.3')).not.toBe('stable')
    expect(getVersionChannel('nightly')).toBeNull()
  })

  it('gives a stable fork build the stable rules and policies', () => {
    for (const channelFor of [
      agentStateRulesChannelForAppVersion,
      releaseAssetPolicyChannelForAppVersion
    ]) {
      expect(channelFor('1.4.268-dlux.1')).toBe('stable')
    }
  })

  it('does not offer an upstream channel that a shared profile saved', () => {
    for (const channel of ['rc', 'hourly', 'adhoc'] as const) {
      expect(isChannelSupportedOnPlatform(channel, 'darwin')).toBe(false)
    }
    expect(isChannelSupportedOnPlatform('stable', 'darwin')).toBe(true)
  })
})
