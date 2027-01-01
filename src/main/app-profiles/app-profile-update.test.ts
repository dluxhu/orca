// The update rules with app profiles: the default app closes running profile apps before it
// installs, and a profile app only checks and opens the default app.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppProfileRow, AppProfileState } from '../../shared/app-profiles/app-profile-rules'
import { hasAppProfiles, UPDATE_CHECK_ARG } from '../../shared/app-profiles/app-profile-paths'

const h = vi.hoisted(() => {
  const state: { profile: null | { id: string }; checkFromMenu: ReturnType<typeof vi.fn> } = {
    profile: null,
    checkFromMenu: vi.fn()
  }
  return state
})

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.4.306', whenReady: async () => {} }
}))
vi.mock('../startup/main-window/main-window-actions', () => ({
  showMessageBoxOnMainWindow: vi.fn()
}))
vi.mock('../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))
vi.mock('./profile-manager', () => ({ readAppProfilesState: vi.fn() }))
vi.mock('./profile-manager-serve', () => ({ changeProfileServe: vi.fn(), runtimePid: vi.fn() }))
vi.mock('./app-profile-reopen', () => ({ noteForReopen: vi.fn() }))
vi.mock('./app-profile', () => ({ getAppProfile: () => h.profile }))
vi.mock('../updater/updater-service-slot', async (original) => ({
  ...(await original<object>()),
  loadUpdaterService: async () => ({ checkForUpdatesFromMenu: h.checkFromMenu })
}))
vi.mock('../updater/releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: vi.fn()
}))

const { closeAppProfilesForUpdate, createProfileUpdateCheck, checkForUpdateIfAsked } =
  await import('./app-profile-update')

function row(id: string, state: AppProfileState): AppProfileRow {
  return {
    id,
    name: id === 'default' ? 'Default' : `Orca ${id}`,
    appPath: `/Apps/${id}.app`,
    userDataPath: `/data/${id}`,
    port: 6768,
    state,
    serviceRuns: false,
    startAtLogin: false,
    openAtLogin: false
  }
}

afterEach(() => {
  h.profile = null
  h.checkFromMenu.mockReset()
})

describe('closeAppProfilesForUpdate (default app, before install)', () => {
  const ok = { ok: true as const, result: {} }
  const pid = async () => Number.NaN

  it('installs at once when no profile app runs; the default app itself does not count', async () => {
    const ask = vi.fn()
    const result = await closeAppProfilesForUpdate({
      list: async () => [row('default', 'running'), row('work', 'stopped')],
      ask,
      stop: vi.fn(),
      pid
    })
    expect(result).toEqual({ kind: 'closed', apps: [] })
    expect(ask).not.toHaveBeenCalled()
  })

  it('asks once with every running or background profile app, and Later closes nothing', async () => {
    const ask = vi.fn(async () => false)
    const stop = vi.fn()
    const result = await closeAppProfilesForUpdate({
      list: async () => [
        row('default', 'running'),
        row('work', 'running'),
        row('home', 'background')
      ],
      ask,
      stop,
      pid
    })
    expect(result).toEqual({ kind: 'later' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith(['Orca work', 'Orca home'])
    expect(stop).not.toHaveBeenCalled()
  })

  it('closes each one and installs once all are stopped', async () => {
    const lists = [
      [row('work', 'running'), row('home', 'background')],
      [row('work', 'stopped'), row('home', 'background')],
      [row('work', 'stopped'), row('home', 'stopped')]
    ]
    const stop = vi.fn(async (_target: AppProfileRow) => ok)
    const result = await closeAppProfilesForUpdate({
      list: async () => lists.shift() ?? [],
      ask: async () => true,
      stop,
      pid,
      sleep: async () => {}
    })
    expect(result).toEqual({
      kind: 'closed',
      apps: [row('work', 'running'), row('home', 'background')]
    })
    expect(stop.mock.calls.map(([target]) => target.id)).toEqual(['work', 'home'])
  })

  it('does not install while one stays open, and names it', async () => {
    const result = await closeAppProfilesForUpdate({
      list: async () => [row('work', 'stopped'), row('home', 'running')],
      ask: async () => true,
      stop: async () => ({ ok: false as const, error: { message: 'cancelled' } }),
      pid,
      sleep: async () => {},
      waitMs: 3_000
    })
    expect(result).toEqual({ kind: 'open', names: ['Orca home'] })
  })

  it('waits for the end of a process that counts as stopped already, up to the limit', async () => {
    const close = (endsAfter: number) => {
      const lists = [[row('work', 'running')]]
      let checks = 0
      return closeAppProfilesForUpdate({
        list: async () => lists.shift() ?? [row('work', 'stopped')],
        ask: async () => true,
        stop: async () => ok,
        pid: async () => 4321,
        isAlive: (target) => target === 4321 && ++checks <= endsAfter,
        sleep: async () => {},
        waitMs: 3_000
      })
    }
    expect(await close(2)).toMatchObject({ kind: 'closed' })
    // The swap must not happen under a profile app that still quits.
    expect(await close(3)).toEqual({ kind: 'open', names: ['Orca work'] })
  })
})

describe('createProfileUpdateCheck (profile app)', () => {
  function setup(latest: string | null) {
    const openDefaultApp = vi.fn(async () => {})
    const check = createProfileUpdateCheck({
      installedVersion: async () => '1.4.306-dlux.1',
      latestTag: async () => latest,
      defaultAppPath: () => '/Applications/Orca @dLux.app',
      openDefaultApp
    })
    return { check, openDefaultApp }
  }

  it('opens the default app for a newer release, once per version', async () => {
    const { check, openDefaultApp } = setup('v1.4.307-dlux.1')
    expect(await check()).toBe(true)
    expect(await check()).toBe(false)
    expect(openDefaultApp).toHaveBeenCalledTimes(1)
    expect(openDefaultApp).toHaveBeenCalledWith('/Applications/Orca @dLux.app')
  })

  it('does nothing when the release is not newer or the check finds none', async () => {
    for (const latest of ['v1.4.306-dlux.1', 'v1.4.305-dlux.2', null]) {
      const { check, openDefaultApp } = setup(latest)
      expect(await check()).toBe(false)
      expect(openDefaultApp).not.toHaveBeenCalled()
    }
  })
})

describe('checkForUpdateIfAsked (default app, a profile app asked)', () => {
  it('runs the menu check in the default app only', async () => {
    checkForUpdateIfAsked(['/Orca', UPDATE_CHECK_ARG])
    await vi.waitFor(() => expect(h.checkFromMenu).toHaveBeenCalledTimes(1))

    checkForUpdateIfAsked(['/Orca'])
    h.profile = { id: 'work' }
    checkForUpdateIfAsked(['/Orca', UPDATE_CHECK_ARG])
    await new Promise((done) => setTimeout(done, 0))
    expect(h.checkFromMenu).toHaveBeenCalledTimes(1)
  })
})

describe('hasAppProfiles (staging waits for the install step)', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })
  function root(registry: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-profile-update-'))
    roots.push(dir)
    if (registry !== undefined) {
      writeFileSync(join(dir, 'profiles.json'), JSON.stringify(registry))
    }
    return dir
  }

  it.runIf(process.platform === 'darwin')('is true only when the registry lists a profile', () => {
    expect(
      hasAppProfiles(root({ version: 1, defaultAppPath: '/A.app', profiles: [{ id: 'w' }] }))
    ).toBe(true)
    expect(hasAppProfiles(root({ version: 1, defaultAppPath: '/A.app', profiles: [] }))).toBe(false)
    expect(hasAppProfiles(root(undefined))).toBe(false)
  })
})
