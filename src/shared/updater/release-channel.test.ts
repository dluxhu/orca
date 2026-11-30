import { describe, expect, it } from 'vitest'
import {
  APP_RELEASE_REPO,
  getReleaseRepoForChannel,
  getVersionChannel,
  hasDedicatedReleaseRepo,
  isReleaseChannel,
  parseDevBuildStamp
} from './release-channel'

// The daily channel was retired; installs and settings from that era must degrade to the main release feed.
describe('retired daily release channel', () => {
  const legacyDailyVersion = '1.4.178-daily.202611281200'

  // Fork patch: `daily` is the fork's Nightly channel, and the fork lists only Stable and Nightly.
  it('keeps a persisted daily override, the fork Nightly', () => {
    expect(isReleaseChannel('daily')).toBe(true)
    expect(isReleaseChannel('rc')).toBe(false)
  })

  it('routes an installed daily build to the main repo as a prerelease', () => {
    const channel = getVersionChannel(legacyDailyVersion)
    expect(channel).toBe('rc')
    expect(channel && hasDedicatedReleaseRepo(channel)).toBe(false)
    expect(parseDevBuildStamp(legacyDailyVersion)).toBeNull()
    // Fork: every app channel reads the fork's releases.
    expect(getReleaseRepoForChannel(channel ?? 'stable')).toBe(APP_RELEASE_REPO)
  })

  it('still classifies the remaining dev channels', () => {
    expect(getVersionChannel('1.4.178-hourly.202611281200')).toBe('hourly')
    expect(getVersionChannel('v1.4.178-adhoc.20261128120000')).toBe('adhoc')
  })
})
