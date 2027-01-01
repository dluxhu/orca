// A fork server must never replace itself with the official Orca, or update where the policy file says no.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseRawManagedPolicy } from '#shared/orca-profiles/orca-managed-policy'
import {
  getRemoteServerUpdaterSnapshot,
  resetRemoteServerUpdaterForTests
} from '../../runtime/hosts/management/remote-server-updater'
import { fetchOrcadReleasePublishedAtMs } from './orcad-release-age-policy'
import { answerOrcadReleaseCheck } from './orcad-release-check'
import { resolveOrcadReleaseTarget } from './orcad-release-source'
import { configureOrcadRemoteUpdaterForLaunch } from './orcad-remote-updater-eligibility'

const device = vi.hoisted((): { policyFile: unknown; updaterLoads: number } => ({
  policyFile: undefined,
  updaterLoads: 0
}))

vi.mock('../../orca-profiles/managed-policy/managed-policy-reader', () => ({
  loadManagedPolicy: async () =>
    device.policyFile === undefined
      ? { status: 'none' }
      : parseRawManagedPolicy(device.policyFile, 'linux-etc')
}))
vi.mock('./orcad-remote-updater', () => ({
  configureOrcadRemoteUpdater: async () => {
    device.updaterLoads += 1
  }
}))

const RELEASES = 'https://github.com/dluxhu/orca/releases'
const TAG_PATH = 'v1.4.329%2Bdlux.2'
const DIGEST = 'a'.repeat(64)

async function forkReleases(input: string | URL | Request): Promise<Response> {
  const url = String(input)
  if (url === `${RELEASES}/latest`) {
    return new Response(null, {
      status: 302,
      headers: { location: `${RELEASES}/tag/${TAG_PATH}` }
    })
  }
  if (url === `${RELEASES}/tag/${TAG_PATH}`) {
    return new Response(null, { status: 200 })
  }
  if (url === `${RELEASES}/download/${TAG_PATH}/orca-server-sha256sums.txt`) {
    return new Response(`${DIGEST}  orca-server-linux-x64.tar.gz\n`)
  }
  throw new Error(`A fork server asked for ${url}`)
}

const check = (currentVersion: string) =>
  answerOrcadReleaseCheck({
    arch: 'x64',
    targetTag: undefined,
    currentVersion,
    signal: new AbortController().signal,
    fetch: undefined,
    resolveRelease: (options) => resolveOrcadReleaseTarget({ ...options, fetcher: forkReleases }),
    assertStoreWritable: async () => {},
    stagedStands: async () => false
  })

describe('the releases a fork server updates from', () => {
  it('offers the next build of the same base from the fork', async () => {
    await expect(check('1.4.329+dlux.1')).resolves.toEqual({
      status: { state: 'available', version: '1.4.329+dlux.2', changelog: null },
      release: {
        tag: 'v1.4.329+dlux.2',
        version: '1.4.329+dlux.2',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: `${RELEASES}/download/${TAG_PATH}/orca-server-linux-x64.tar.gz`,
        expectedSha256: DIGEST
      }
    })
  })

  it.each(['1.4.329+dlux.2', '1.4.329+dlux.10', '1.4.330+dlux.1'])(
    'stays on %s',
    async (currentVersion) => {
      await expect(check(currentVersion)).resolves.toMatchObject({
        status: { state: 'not-available' },
        release: null
      })
    }
  )

  it("asks for the fork release's age", async () => {
    const asked: string[] = []
    await fetchOrcadReleasePublishedAtMs('v1.4.329+dlux.2', async (url) => {
      asked.push(url)
      return new Response('{}')
    })
    expect(asked).toEqual([`https://api.github.com/repos/dluxhu/orca/releases/tags/${TAG_PATH}`])
  })
})

describe.skipIf(process.platform === 'win32')('disableUpdates in the device policy file', () => {
  const roots: string[] = []
  afterEach(async () => {
    resetRemoteServerUpdaterForTests()
    device.policyFile = undefined
    device.updaterLoads = 0
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true })
    }
  })

  async function start(policyFile: unknown): Promise<boolean> {
    const root = await mkdtemp(join(tmpdir(), 'orcad-fork-policy-'))
    roots.push(root)
    await mkdir(join(root, 'orca-server', 'bin'), { recursive: true })
    await mkdir(join(root, 'data'))
    await writeFile(join(root, 'orca-server', 'bin', 'orca-ide'), '')
    await writeFile(
      join(root, 'orca-server', 'VERSION'),
      'orca 1.4.329+dlux.1\norcad 0.1.0+aaaaaaaaaaaa\ntarget linux-x64-glibc\nnode 24.1.0\n'
    )
    device.policyFile = policyFile
    return configureOrcadRemoteUpdaterForLaunch(
      { platform: 'linux', arch: 'x64', supervisorOwned: true, managed: false },
      {
        installRoot: join(root, 'orca-server', 'orcad'),
        userDataPath: join(root, 'data'),
        getShutdownTrigger: () => null
      }
    )
  }

  it.each([{ disableUpdates: true }, { DisableUpdates: 1 }, { disableUpdates: 'yes' }])(
    'starts no updater for %j',
    async (policyFile) => {
      await expect(start(policyFile)).resolves.toBe(false)
      expect(device.updaterLoads).toBe(0)
      await expect(getRemoteServerUpdaterSnapshot('runtime')).resolves.toMatchObject({
        support: { automatic: false, reason: 'disabled-by-host-policy' }
      })
    }
  )

  it.each([undefined, { disableUpdates: false }, { disableTelemetry: true }])(
    'starts the updater for %j',
    async (policyFile) => {
      await expect(start(policyFile)).resolves.toBe(true)
      expect(device.updaterLoads).toBe(1)
    }
  )
})
