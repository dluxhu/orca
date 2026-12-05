// How a serve listens. See docs/fork/profiles-design.md, section 4.
import { getAppProfile } from './app-profile'
import { isAppStartedServe } from './app-profile-dock'

/**
 * A profile's serve without --bind listens like the desktop app: on loopback until a device pairs,
 * then on the network, never for public addresses unless --allow-public (owner, 2026-12-02). So
 * does the default app's serve that an app start started (item 82); its other serves keep
 * upstream's rule. An explicit --bind keeps upstream's serve rule: on the network from the start.
 */
export function serveNetworkOf(
  serve: { bind?: string; allowPublic: boolean; refusePublic: boolean } | null,
  isProfile = getAppProfile() !== null || isAppStartedServe()
): { exposeNetworkByDefault: boolean; refusePublic: boolean } {
  if (!serve) {
    return { exposeNetworkByDefault: false, refusePublic: false }
  }
  const profileRule = isProfile && serve.bind === undefined
  return {
    exposeNetworkByDefault: !profileRule,
    refusePublic: serve.refusePublic === true || (profileRule && !serve.allowPublic)
  }
}
