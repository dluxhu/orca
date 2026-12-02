import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/none' } }))

import { APP_PROFILE_MARKER, KEEP_RUNNING_FILE } from '../../shared/app-profiles/app-profile-paths'
import { migrateKeepRunning, profileAwareQuit } from './app-profile-quit'

describe('profileAwareQuit', () => {
  it("stops a profile's serve at Quit unless it keeps running in the background", async () => {
    const userData = mkdtempSync(join(tmpdir(), 'keep-running-'))
    writeFileSync(join(userData, APP_PROFILE_MARKER), '{"id":"work"}')
    const closeWindows = vi.fn()
    const stop = vi.fn()
    const quit = profileAwareQuit(closeWindows, { userDataPath: () => userData, stop })
    await quit()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(closeWindows).not.toHaveBeenCalled()
    writeFileSync(join(userData, KEEP_RUNNING_FILE), '')
    await quit()
    expect(closeWindows).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('closes only the windows of any other serve, as upstream does', async () => {
    const closeWindows = vi.fn()
    const stop = vi.fn()
    const userData = mkdtempSync(join(tmpdir(), 'not-a-profile-'))
    await profileAwareQuit(closeWindows, { userDataPath: () => userData, stop })()
    expect(closeWindows).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })
})

describe('migrateKeepRunning', () => {
  it('turns Keep running on once for a profile that has its login job', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'migrate-'))
    const unit = join(userData, 'job.plist')
    writeFileSync(unit, '')
    await migrateKeepRunning(userData, unit)
    expect(existsSync(join(userData, KEEP_RUNNING_FILE))).toBe(true)
    // Turned off later, it stays off.
    rmSync(join(userData, KEEP_RUNNING_FILE))
    await migrateKeepRunning(userData, unit)
    expect(existsSync(join(userData, KEEP_RUNNING_FILE))).toBe(false)
  })

  it('leaves a profile without a login job off', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'migrate-'))
    await migrateKeepRunning(userData, join(userData, 'none.plist'))
    expect(existsSync(join(userData, KEEP_RUNNING_FILE))).toBe(false)
  })
})
