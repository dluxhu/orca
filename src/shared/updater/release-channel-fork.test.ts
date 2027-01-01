import { describe, expect, it } from 'vitest'
import {
  getVersionChannel,
  isChannelSupportedOnPlatform,
  RELEASE_CHANNEL_LABELS,
  RELEASE_CHANNELS
} from './release-channel'
import { compareAppVersions } from '../app-lifecycle/identity/app-version'
import { compareVersions } from '../../main/updater/releases/updater-fallback'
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
    expect(getVersionChannel('1.4.329+dlux.1')).toBe('stable')
    expect(getVersionChannel('v1.4.329+dlux.12')).toBe('stable')
    expect(getVersionChannel('1.4.330-rc.1+dlux.1')).toBe('rc')
    // A build of the ended Nightly is not a stable build.
    expect(getVersionChannel('1.4.268-daily.202611201835-dlux.3')).not.toBe('stable')
    expect(getVersionChannel('nightly')).toBeNull()
  })

  it.each([
    ['compareAppVersions', compareAppVersions],
    ['compareVersions', compareVersions]
  ])('%s orders a fork build above its base', (_name, compare) => {
    const ordered = [
      '1.4.329-dlux.4',
      '1.4.329',
      '1.4.329+dlux.1',
      '1.4.329+dlux.2',
      '1.4.329+dlux.10',
      '1.4.330'
    ]
    const signs = ordered.map((left) => ordered.map((right) => Math.sign(compare(left, right))))
    expect(signs).toEqual(ordered.map((_, i) => ordered.map((_, j) => Math.sign(i - j))))
    // Only a `+dlux.N` build part counts, not the build hash of another tool's version.
    for (const other of ['1.4.329+9f2a4c6e8b0d', '1.4.329+dlux', '1.4.329+dlux.1.2']) {
      expect(compare(other, '1.4.329')).toBe(0)
      expect(compare(other, '1.4.329+dlux.1')).toBeLessThan(0)
    }
  })

  it('gives a stable fork build the stable rules and policies', () => {
    for (const channelFor of [
      agentStateRulesChannelForAppVersion,
      releaseAssetPolicyChannelForAppVersion
    ]) {
      expect(channelFor('1.4.268-dlux.1')).toBe('stable')
      expect(channelFor('1.4.329+dlux.1')).toBe('stable')
    }
  })

  it('does not offer an upstream channel that a shared profile saved', () => {
    for (const channel of ['rc', 'hourly', 'adhoc'] as const) {
      expect(isChannelSupportedOnPlatform(channel, 'darwin')).toBe(false)
    }
    expect(isChannelSupportedOnPlatform('stable', 'darwin')).toBe(true)
  })
})
