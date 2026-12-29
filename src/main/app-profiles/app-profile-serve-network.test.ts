import { describe, expect, it, vi } from 'vitest'

vi.mock('./app-profile', () => ({ getAppProfile: () => null }))
const h = vi.hoisted(() => ({ appStarted: false }))
vi.mock('./app-profile-dock', () => ({ isAppStartedServe: () => h.appStarted }))

import { serveNetworkOf } from './app-profile-serve-network'

const serve = { allowPublic: false, refusePublic: false }

describe('serveNetworkOf', () => {
  it('keeps a profile serve without --bind on loopback until pairing, and never public', () => {
    expect(serveNetworkOf(serve, true)).toEqual({
      exposeNetworkByDefault: false,
      refusePublic: true
    })
    expect(serveNetworkOf({ ...serve, allowPublic: true }, true).refusePublic).toBe(false)
  })

  it('keeps upstream serve for an explicit --bind and for the default app', () => {
    const bound = { ...serve, bind: '0.0.0.0', refusePublic: true }
    expect(serveNetworkOf(bound, true)).toEqual({
      exposeNetworkByDefault: true,
      refusePublic: true
    })
    expect(serveNetworkOf(serve, false)).toEqual({
      exposeNetworkByDefault: true,
      refusePublic: false
    })
  })

  it("keeps the default app's serve that an app start started on loopback until pairing", () => {
    h.appStarted = true
    try {
      expect(serveNetworkOf(serve)).toEqual({ exposeNetworkByDefault: false, refusePublic: true })
    } finally {
      h.appStarted = false
    }
    expect(serveNetworkOf(serve)).toEqual({ exposeNetworkByDefault: true, refusePublic: false })
  })

  it('leaves the desktop app as it is', () => {
    expect(serveNetworkOf(null, true)).toEqual({
      exposeNetworkByDefault: false,
      refusePublic: false
    })
  })
})
