import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installNetRequestFetchAdapter } from '../testing/updater-net-request.fixture'
import { getReleaseRepoForChannel } from '../../../shared/updater/release-channel'

// Fork patch dlux/fork-release-channel: /releases/latest accepts a stable fork version.
const { netFetchMock, netRequestMock } = vi.hoisted(() => ({
  netFetchMock: vi.fn(),
  netRequestMock: vi.fn()
}))

vi.mock('electron', () => ({
  net: { fetch: netFetchMock, request: netRequestMock }
}))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: netFetchMock, proxySession: () => null })
}))
vi.mock('./updater-release-api-token', () => ({
  resolveReleaseApiToken: async () => null,
  rejectReleaseApiToken: () => {}
}))

const ORIGINAL_PLATFORM = process.platform
const RELEASES = `https://github.com/${getReleaseRepoForChannel('stable')}/releases`
// A build of the ended Nightly, still published on the fork.
const NIGHTLY = 'v1.4.268-daily.202611201835-dlux.3'

function manifest(tag: string): string {
  const version = tag.replace(/^v/, '')
  return [`version: ${version}`, 'files:', `  - url: orca-${version}-arm64-mac.zip`].join('\n')
}

function respond(latestTag: string): void {
  netFetchMock.mockImplementation((url: string, init?: { method?: string }) => {
    if (url === `${RELEASES}/latest`) {
      return Promise.resolve({
        ok: false,
        status: 302,
        headers: { get: () => `${RELEASES}/tag/${latestTag}` }
      })
    }
    const manifestMatch = url.match(/\/releases\/download\/([^/]+)\/latest-mac\.yml$/)
    if (manifestMatch) {
      const tag = decodeURIComponent(manifestMatch[1])
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(manifest(tag)) })
    }
    if (init?.method === 'HEAD' && url.startsWith(`${RELEASES}/download/`)) {
      return Promise.resolve({ ok: true, status: 200 })
    }
    return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('') })
  })
}

describe('fork latest stable release', () => {
  beforeEach(() => {
    vi.resetModules()
    netFetchMock.mockReset()
    netRequestMock.mockReset()
    installNetRequestFetchAdapter(netRequestMock, netFetchMock)
    Object.defineProperty(process, 'platform', { value: 'darwin' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM })
  })

  it('accepts a stable fork version from /releases/latest', async () => {
    respond('v1.4.259-dlux.8')
    const { fetchLatestStableReleaseTag } = await import('./updater-latest-stable-release')

    expect(await fetchLatestStableReleaseTag('1.4.259-dlux.7')).toEqual({ tag: 'v1.4.259-dlux.8' })
  })

  it.each(['1.4.323-dlux.4', '1.4.329+dlux.1'])(
    'finds a `+dlux.N` release in both GitHub feeds from %s',
    async (installed) => {
      respond('v1.4.329+dlux.2')
      const answer = netFetchMock.getMockImplementation()
      // GitHub writes the tag as it is in the redirect, and with %2B in the Atom feed.
      const entry = `<entry><updated>2027-01-01T00:00:00Z</updated><link href="${RELEASES}/tag/v1.4.329%2Bdlux.2"/></entry>`
      netFetchMock.mockImplementation((url: string, init?: { method?: string }) =>
        url.endsWith('/releases.atom')
          ? Promise.resolve(new Response(entry, { status: 200 }))
          : answer?.(url, init)
      )
      const { fetchLatestStableReleaseTag } = await import('./updater-latest-stable-release')
      const { fetchNewerReleaseTagsWithReadiness } = await import('./updater-prerelease-feed')

      expect(await fetchLatestStableReleaseTag(installed)).toEqual({ tag: 'v1.4.329+dlux.2' })
      expect(
        await fetchNewerReleaseTagsWithReadiness(installed, 1, { includePrerelease: false })
      ).toMatchObject({ state: 'ready', tags: ['v1.4.329+dlux.2'] })
    }
  )

  it('refuses a nightly from /releases/latest', async () => {
    respond(NIGHTLY)
    const { fetchLatestStableReleaseTag } = await import('./updater-latest-stable-release')

    expect(await fetchLatestStableReleaseTag('1.4.259-dlux.7')).toEqual({ tag: null })
  })
})
