// The note of what an update closes: two versions of Orca share this file, and it works once.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AppProfileRow, AppProfileState } from '../../shared/app-profiles/app-profile-rules'

const h = vi.hoisted(() => ({
  userData: '',
  hasWindow: true,
  rows: vi.fn<() => AppProfileRow[]>(),
  openMain: vi.fn(),
  openApp: vi.fn(),
  start: vi.fn(async (_change: { kind: string; id: string }) => ({ ok: true, result: {} }))
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => h.userData
}))
vi.mock('../window/app-window-registry', () => ({ hasFullTrustWindow: () => h.hasWindow }))
vi.mock('./app-profile-serve-restart', () => ({ openWindowWhenServing: h.openMain }))
vi.mock('./profile-manager', () => ({ readAppProfilesState: async () => ({ rows: h.rows() }) }))
vi.mock('./profile-manager-serve', () => ({ changeProfileServe: h.start }))
vi.mock('./profile-manager-window', () => ({ openApp: h.openApp }))

import { noteForReopen, reopenAfterFailedInstall, reopenAfterUpdate } from './app-profile-reopen'

function row(id: string, state: AppProfileState): AppProfileRow {
  return {
    id,
    name: id,
    appPath: `/Apps/${id}.app`,
    userDataPath: `/data/${id}`,
    port: 6768,
    state,
    startAtLogin: false
  }
}

const started = () => h.start.mock.calls.map(([change]) => change)

beforeEach(() => {
  h.userData = mkdtempSync(join(tmpdir(), 'orca-reopen-'))
  h.hasWindow = true
  h.rows.mockReturnValue([row('work', 'stopped'), row('home', 'stopped'), row('off', 'stopped')])
})
afterEach(() => {
  rmSync(h.userData, { recursive: true, force: true })
  vi.clearAllMocks()
})

it('opens the window and exactly the closed profile apps after the update, once', async () => {
  await noteForReopen([row('work', 'running'), row('home', 'background')])

  await reopenAfterUpdate(Promise.resolve(true))
  expect(h.openMain).toHaveBeenCalledTimes(1)
  expect(h.openApp.mock.calls).toEqual([['/Apps/work.app']])
  // It ran without a window, so it comes back without one.
  expect(started()).toEqual([{ kind: 'start', id: 'home' }])

  await reopenAfterUpdate(Promise.resolve(false))
  await reopenAfterFailedInstall()
  expect(h.openMain).toHaveBeenCalledTimes(1)
  expect(h.openApp).toHaveBeenCalledTimes(1)
  expect(h.start).toHaveBeenCalledTimes(1)
})

it('opens only the main window after an update by a version that wrote no note', async () => {
  await reopenAfterUpdate(Promise.resolve(true))
  expect(h.openMain).toHaveBeenCalledTimes(1)
  expect(h.openApp).not.toHaveBeenCalled()
  expect(h.start).not.toHaveBeenCalled()
})

it('opens no window after an update of a server that showed none', async () => {
  h.hasWindow = false
  await noteForReopen([])
  await reopenAfterUpdate(Promise.resolve(true))
  expect(h.openMain).not.toHaveBeenCalled()
})

it('opens nothing at any other start, and drops the note that was left over', async () => {
  await noteForReopen([row('work', 'running')])
  await reopenAfterUpdate(Promise.resolve(false))
  expect(h.openMain).not.toHaveBeenCalled()
  expect(h.openApp).not.toHaveBeenCalled()
  expect(existsSync(join(h.userData, 'reopen-after-update.json'))).toBe(false)
})

it('opens the profile apps again at once when the install fails, and nothing later', async () => {
  await noteForReopen([row('work', 'running')])
  await reopenAfterFailedInstall()
  expect(h.openApp.mock.calls).toEqual([['/Apps/work.app']])
  expect(h.openMain).not.toHaveBeenCalled()

  await reopenAfterUpdate(Promise.resolve(false))
  await reopenAfterFailedInstall()
  expect(h.openApp).toHaveBeenCalledTimes(1)
})

it('leaves a profile app alone that runs again already, or that is gone', async () => {
  await noteForReopen([row('work', 'running'), row('home', 'background'), row('gone', 'running')])
  h.rows.mockReturnValue([row('work', 'running'), row('home', 'background')])
  await reopenAfterUpdate(Promise.resolve(true))
  expect(h.openApp).not.toHaveBeenCalled()
  expect(h.start).not.toHaveBeenCalled()
})
