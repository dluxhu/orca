import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { installServeService, type ServeServiceDeps } from '../server/serve-service'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import { serveServiceUnitOf } from './app-profile-list'
import { setAppServeSettings } from './app-profile-serve-settings'
import {
  app,
  calls,
  deps,
  dir,
  env,
  file,
  installProfileEditHarness,
  makeProfile,
  serviceState
} from './app-profile-edit.test-support'

let servicePid: number | null

installProfileEditHarness()
beforeEach(() => {
  servicePid = null
  serviceState.pid = () => servicePid
  serviceState.failRegister = () => false
})

const orca = (): string => {
  const path = join(app, 'Contents', 'Resources', 'bin', 'orca')
  file(path, '#!/bin/sh\n')
  return path
}

/** The job that Start at login writes for this userData (`orca serve service install --no-start`). */
async function writeJob(userDataPath: string, port: string): Promise<string> {
  const serviceDeps: ServeServiceDeps = {
    platform: 'darwin',
    env: { ...env(), HOME: dir, PATH: '/usr/bin', ORCA_USER_DATA_PATH: userDataPath },
    homeDir: dir,
    uid: 501,
    run: async () => ({ code: 0, out: '' })
  }
  const result = await installServeService(
    { command: orca(), port, dryRun: false, start: false },
    serviceDeps
  )
  return String(result.unitPath)
}

/** The job's ProgramArguments after the command. */
function jobArgs(unitPath: string): string[] {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(
    readFileSync(unitPath, 'utf8')
  )![1]
  return [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1]).slice(1)
}

const registry = (): Record<string, unknown> & { profiles: Record<string, unknown>[] } =>
  JSON.parse(readFileSync(join(dir, 'data', 'profiles.json'), 'utf8'))

describe.skipIf(process.platform !== 'darwin')('orca profiles set-serve', () => {
  it("keeps today's job when nothing is saved", async () => {
    const work = makeProfile()
    const unitPath = await writeJob(work.userDataPath, '6800')
    expect(jobArgs(unitPath)).toEqual(['serve', '--supervise', '--no-pairing', '--port', '6800'])
  })

  it('writes the saved settings into every new job, as serve flags', async () => {
    const work = makeProfile()
    await setAppServeSettings({
      id: 'work',
      settings: { bind: '0.0.0.0', pairingAddress: '100.64.0.9', pairing: true },
      ...deps()
    })
    expect(registry().profiles[0].serve).toEqual({
      bind: '0.0.0.0',
      pairingAddress: '100.64.0.9',
      refusePublic: true,
      pairing: true
    })
    const unitPath = await writeJob(work.userDataPath, '6800')
    expect(jobArgs(unitPath)).toEqual([
      'serve',
      '--supervise',
      '--port',
      '6800',
      '--bind',
      '0.0.0.0',
      '--pairing-address',
      '100.64.0.9',
      '--refuse-public'
    ])
  })

  it('puts them into the existing job, keeps its command and port, and restarts it when loaded', async () => {
    const work = makeProfile()
    const unitPath = await writeJob(work.userDataPath, '6768')
    servicePid = 777
    const result = await setAppServeSettings({
      id: 'work',
      settings: { bind: '0.0.0.0' },
      ...deps()
    })
    expect(result.serveService).toBe('restarted')
    expect(readFileSync(unitPath, 'utf8')).toContain(`<string>${orca()}</string>`)
    expect(jobArgs(unitPath)).toEqual([
      'serve',
      '--supervise',
      '--no-pairing',
      '--port',
      '6768',
      '--bind',
      '0.0.0.0',
      '--refuse-public'
    ])
    expect(calls.filter((call) => call[0].endsWith('launchctl')).map((call) => call[1])).toEqual([
      'bootout',
      'bootstrap'
    ])
  })

  it('drops --refuse-public only when the owner turns it off', async () => {
    const work = makeProfile()
    const unitPath = await writeJob(work.userDataPath, '6800')
    await setAppServeSettings({
      id: 'work',
      settings: { bind: '0.0.0.0', refusePublic: false },
      ...deps()
    })
    expect(jobArgs(unitPath)).not.toContain('--refuse-public')
    expect(jobArgs(unitPath)).toContain('--bind')
  })

  it('goes back to the built-in job with no option', async () => {
    const work = makeProfile()
    const unitPath = await writeJob(work.userDataPath, '6800')
    await setAppServeSettings({ id: 'work', settings: { pairing: true }, ...deps() })
    expect(jobArgs(unitPath)).not.toContain('--no-pairing')
    const result = await setAppServeSettings({ id: 'work', settings: {}, ...deps() })
    expect(result.serve).toBeNull()
    expect(registry().profiles[0]).not.toHaveProperty('serve')
    expect(jobArgs(unitPath)).toEqual(['serve', '--supervise', '--no-pairing', '--port', '6800'])
  })

  it('refuses what serve refuses, and saves nothing', async () => {
    makeProfile()
    await expect(
      setAppServeSettings({ id: 'work', settings: { bind: 'not an address' }, ...deps() })
    ).rejects.toThrow()
    expect(registry().profiles[0]).not.toHaveProperty('serve')
  })

  it("saves the default app's settings as defaultServe, for its own job", async () => {
    makeProfile()
    const defaultData = getPlatformUserDataPath('darwin', dir)
    const unitPath = serveServiceUnitOf(defaultData, true, dir).unitPath
    expect(unitPath).toBe(await writeJob(defaultData, '6768'))
    await setAppServeSettings({
      id: 'default',
      settings: { bind: '127.0.0.1', pairing: true },
      defaultUserDataPath: defaultData,
      ...deps()
    })
    expect(registry().defaultServe).toEqual({
      bind: '127.0.0.1',
      refusePublic: true,
      pairing: true
    })
    expect(jobArgs(unitPath)).toEqual([
      'serve',
      '--supervise',
      '--port',
      '6768',
      '--bind',
      '127.0.0.1',
      '--refuse-public'
    ])
  })
})
