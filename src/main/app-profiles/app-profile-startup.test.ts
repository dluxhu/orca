import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { setPath, setName, hasSwitch, profile, userData, reopenAfterUpdate } = vi.hoisted(() => ({
  userData: { current: '' },
  reopenAfterUpdate: vi.fn(async (_afterUpdate: Promise<boolean>) => {}),
  setPath: vi.fn(),
  setName: vi.fn(),
  hasSwitch: vi.fn(() => false),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: types an initial value that the tests replace.
  profile: { current: null as null | { id: string; userDataPath: string } }
}))
vi.mock('electron', () => ({
  app: {
    setPath,
    setName,
    commandLine: { hasSwitch },
    isPackaged: true,
    getVersion: () => '1.4.323-dlux.5'
  }
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData.current
}))
vi.mock('./app-profile-update', () => ({ offerRestartAfterUpdate: () => {} }))
vi.mock('./app-profile-reopen', () => ({ reopenAfterUpdate }))
vi.mock('./app-profile', () => ({ getAppProfile: () => profile.current }))

import {
  applyAppProfileSettingsSeed,
  configureAppProfileStartup,
  endsProfileStart
} from './app-profile-startup'
import { serveServiceUnitOf } from '../../cli/app-profiles/app-profile-list'

let home: string

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-profile-startup-'))
  vi.stubEnv('HOME', home)
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  setPath.mockClear()
  setName.mockClear()
  hasSwitch.mockReturnValue(false)
})

describe('configureAppProfileStartup', () => {
  it('pins the own folder and writes its marker', () => {
    profile.current = { id: 'work', userDataPath: join(home, 'work') }
    expect(configureAppProfileStartup(false)).toBe(profile.current)
    expect(setPath).toHaveBeenCalledWith('userData', join(home, 'work'))
    expect(existsSync(join(home, 'work', 'orca-app-profile.json'))).toBe(true)
    // Its own Keychain item: "orca-work Safe Storage".
    expect(setName).toHaveBeenCalledWith('orca-work')
  })

  it('marks no folder given with --user-data-dir', () => {
    profile.current = { id: 'work', userDataPath: join(home, 'given') }
    hasSwitch.mockReturnValue(true)
    configureAppProfileStartup(false)
    expect(setPath).not.toHaveBeenCalled()
    expect(existsSync(join(home, 'given', 'orca-app-profile.json'))).toBe(false)
    expect(setName).toHaveBeenCalledWith('orca-work')
  })

  it('records a rename in Finder in the registry and in its own serve unit', () => {
    const userDataPath = join(home, 'data', 'work')
    const oldApp = join(home, 'apps', 'Orca - Work.app')
    const newApp = join(home, 'apps', 'Orca - Finder.app')
    mkdirSync(join(newApp, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(
      join(newApp, 'Contents', 'Info.plist'),
      '<dict><key>OrcaAppProfileId</key><string>work</string></dict>'
    )
    mkdirSync(userDataPath, { recursive: true })
    writeFileSync(
      join(home, 'data', 'profiles.json'),
      JSON.stringify({
        profiles: [{ id: 'work', name: 'Orca - Work', appPath: oldApp, userDataPath }]
      })
    )
    const { unitPath } = serveServiceUnitOf(userDataPath, false, home)
    mkdirSync(join(unitPath, '..'), { recursive: true })
    writeFileSync(unitPath, `<string>${oldApp}/Contents/Resources/bin</string>`)
    const execPath = process.execPath
    Object.defineProperty(process, 'execPath', {
      value: join(newApp, 'Contents', 'MacOS', 'Orca'),
      configurable: true
    })
    try {
      profile.current = { id: 'work', userDataPath }
      configureAppProfileStartup(false)
    } finally {
      Object.defineProperty(process, 'execPath', { value: execPath, configurable: true })
    }
    const registry = JSON.parse(readFileSync(join(home, 'data', 'profiles.json'), 'utf8'))
    expect(registry.profiles[0]).toMatchObject({ name: 'Orca - Finder', appPath: newApp })
    expect(readFileSync(unitPath, 'utf8')).toBe(`<string>${newApp}/Contents/Resources/bin</string>`)
  })

  it('does nothing for the default app', () => {
    profile.current = null
    expect(configureAppProfileStartup(false)).toBeNull()
    expect(setPath).not.toHaveBeenCalled()
    expect(setName).not.toHaveBeenCalled()
  })
})

describe('applyAppProfileSettingsSeed', () => {
  it('applies the copied settings once and removes the seed', () => {
    const folder = join(home, 'seeded')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'orca-settings-seed.json'), JSON.stringify({ theme: 'dark' }))
    const updateSettings = vi.fn()
    applyAppProfileSettingsSeed(folder, { updateSettings })
    applyAppProfileSettingsSeed(folder, { updateSettings })
    expect(updateSettings).toHaveBeenCalledTimes(1)
    expect(updateSettings).toHaveBeenCalledWith({ theme: 'dark' })
    expect(existsSync(join(folder, 'orca-settings-seed.json'))).toBe(false)
  })

  it('ignores a seed that is not a settings object, never throws, and removes it', () => {
    const folder = join(home, 'bad-seed')
    mkdirSync(folder, { recursive: true })
    const updateSettings = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const content of ['null', '5', '[]', '"x"', '{"theme":']) {
      writeFileSync(join(folder, 'orca-settings-seed.json'), content)
      expect(() => applyAppProfileSettingsSeed(folder, { updateSettings })).not.toThrow()
      expect(existsSync(join(folder, 'orca-settings-seed.json'))).toBe(false)
    }
    expect(updateSettings).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('applies only known settings keys, and survives a store that throws', () => {
    const folder = join(home, 'keys-seed')
    mkdirSync(folder, { recursive: true })
    const seed = join(folder, 'orca-settings-seed.json')
    writeFileSync(seed, JSON.stringify({ theme: 'dark', notASetting: 1, __proto__x: 2 }))
    const updateSettings = vi.fn()
    applyAppProfileSettingsSeed(folder, { updateSettings })
    expect(updateSettings).toHaveBeenCalledWith({ theme: 'dark' })
    writeFileSync(seed, JSON.stringify({ theme: 'dark' }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() =>
      applyAppProfileSettingsSeed(folder, {
        updateSettings: () => {
          throw new Error('store failed')
        }
      })
    ).not.toThrow()
    expect(existsSync(seed)).toBe(false)
    warn.mockRestore()
  })
})

describe('isDefaultAppOwnServe', () => {
  it("is the serve an app start started, or the default app's own login job, nothing else", async () => {
    const { isDefaultAppOwnServe } = await import('./app-profile-startup')
    expect(isDefaultAppOwnServe({ ORCA_APP_STARTED_SERVE: '1' })).toBe(true)
    expect(isDefaultAppOwnServe({ XPC_SERVICE_NAME: 'com.stablyai.orca.serve' })).toBe(true)
    // Another launch agent's serve (a bots server) and a terminal serve keep upstream's serve.
    expect(isDefaultAppOwnServe({ XPC_SERVICE_NAME: 'com.example.orca-serve' })).toBe(false)
    expect(isDefaultAppOwnServe({ XPC_SERVICE_NAME: 'com.stablyai.orca.serve.abc123' })).toBe(false)
    expect(isDefaultAppOwnServe({ XPC_SERVICE_NAME: '0' })).toBe(false)
  })
})

// The handoff file as 1.4.323-dlux.4 writes it: that version cannot change any more.
describe('a start of the default app serve', () => {
  const requested = {
    schemaVersion: 1,
    phase: 'install-requested',
    fromVersion: '1.4.323-dlux.4',
    targetVersion: '1.4.323-dlux.5',
    servingPid: 4321
  }
  const NOW = Date.UTC(2027, 0, 1)
  const appStarted = { ORCA_APP_STARTED_SERVE: '1' }
  const loginJob = { XPC_SERVICE_NAME: 'com.stablyai.orca.serve' }

  /** Whether the start follows an update; null: it does not even ask, so nothing can open. */
  async function start(
    env: Record<string, string>,
    handoff: object | null,
    { platform = 'darwin', ageMs = 0 } = {}
  ): Promise<boolean | null> {
    profile.current = null
    userData.current = mkdtempSync(join(home, 'default-'))
    const file = join(userData.current, 'serve-update-handoff.json')
    if (handoff) {
      writeFileSync(file, JSON.stringify(handoff))
      const writtenAt = (NOW - ageMs) / 1000
      utimesSync(file, writtenAt, writtenAt)
    }
    vi.stubEnv('XPC_SERVICE_NAME', '0')
    vi.stubEnv('ORCA_APP_STARTED_SERVE', undefined)
    vi.stubEnv('ORCA_SERVE_UPDATE_HANDOFF_PATH', file)
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    let result: boolean | null = null
    const realPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    reopenAfterUpdate.mockClear()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    try {
      expect(endsProfileStart(null, true)).toBe(false)
      await vi.dynamicImportSettled()
      const call = reopenAfterUpdate.mock.calls[0]
      result = call ? await call[0] : null
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
      clock.mockRestore()
    }
    return result
  }

  it('follows an update when the old version was quit for it', async () => {
    expect(await start(appStarted, requested)).toBe(true)
    expect(await start(loginJob, requested)).toBe(true)
  })

  it('does not follow one after a restart, a crash, a failed update or a login', async () => {
    expect(await start(appStarted, null)).toBe(false)
    expect(await start(loginJob, null)).toBe(false)
    expect(await start(appStarted, { ...requested, phase: 'failed', reason: 'crash' })).toBe(false)
    expect(await start(appStarted, { ...requested, targetVersion: '1.4.323-dlux.6' })).toBe(false)
    // An update that a shutdown cut short: the login start much later opens nothing.
    expect(await start(loginJob, requested, { ageMs: 60 * 60_000 })).toBe(false)
  })

  it('opens nothing on Linux, or in a serve that the app did not start', async () => {
    expect(await start(appStarted, requested, { platform: 'linux' })).toBeNull()
    expect(await start({}, requested)).toBeNull()
    expect(await start({ XPC_SERVICE_NAME: 'com.example.orca-serve' }, requested)).toBeNull()
  })
})
