import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { beginMacUpdateDownload, isMacInstallerReady } from './updater-mac-install'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      commandLine: { getSwitchValue: () => '' },
      getVersion: () => '1.4.272'
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('./shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: () => null }))
vi.mock('./macos-shipit-scheduling', () => ({ configureMacShipItScheduling: () => {} }))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: null })
}))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: [`v${version}`] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
// The profile apps of the Mac that runs the test must not change its staging or install.
const profiles = vi.hoisted(() => ({
  registered: false,
  close: vi.fn(async (): Promise<unknown> => ({ kind: 'closed' })),
  reopenAfterFailure: vi.fn(async () => {})
}))
vi.mock('../../../shared/app-profiles/app-profile-paths', async (original) => ({
  ...(await original<object>()),
  hasAppProfiles: () => profiles.registered
}))
vi.mock('../../app-profiles/app-profile-update', () => ({
  closeRunningAppProfilesForUpdate: profiles.close
}))
vi.mock('../../app-profiles/app-profile-reopen', () => ({
  reopenAfterFailedInstall: profiles.reopenAfterFailure
}))

const version = '1.4.273'
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: () => {},
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version })
  },
  downloadUpdate: async () => []
})

afterEach(() => {
  profiles.registered = false
  profiles.close.mockReset()
  profiles.close.mockResolvedValue({ kind: 'closed' })
  vi.clearAllTimers()
  vi.useRealTimers()
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  beginMacUpdateDownload()
})

it.runIf(process.platform === 'darwin')(
  'with profile apps: stages only at install, and does not install while one stays open',
  async () => {
    profiles.registered = true
    profiles.close.mockResolvedValue({ kind: 'open', names: ['Orca work'] })
    vi.useFakeTimers({ now: 0 })
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version })
    // Nothing went to Squirrel, so a plain quit of this app installs nothing.
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', version })
    expect(isMacInstallerReady(version)).toBe(false)

    updater.quitAndInstall('manual')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(profiles.close).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      version,
      retryAction: 'install',
      message: expect.stringContaining('Orca work')
    })
    expect(updater.isQuittingForUpdate()).toBe(false)
    // Uses up the note, so that no later start opens anything.
    expect(profiles.reopenAfterFailure).toHaveBeenCalled()
  }
)
