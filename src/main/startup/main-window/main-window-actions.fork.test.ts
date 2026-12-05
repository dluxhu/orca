// Fork patch (app profiles): one Quit Completely... in a profile's serve stops the sessions and the serve.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const h = vi.hoisted(() => ({
  profileServe: false,
  confirm: vi.fn(async () => false),
  quitServe: vi.fn(async () => {})
}))
vi.mock('electron', () => ({
  app: { focus: vi.fn(), isReady: () => true, quit: vi.fn() },
  clipboard: { writeText: vi.fn() },
  dialog: { showMessageBox: vi.fn() }
}))
vi.mock('../../app-profiles/app-profile-dock', () => ({
  isProfileServe: () => h.profileServe,
  quitServeCompletely: h.quitServe
}))
vi.mock('../quit/quit-and-stop-all-sessions-prompt', () => ({
  confirmQuitAndStopAllSessions: h.confirm,
  explainStopAllSessionsUnavailable: vi.fn(async () => false)
}))
vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => ({})
}))
vi.mock('../../ipc/pty/ipc/pty-management', () => ({
  confirmNoDaemonSessionsRemain: async () => true
}))

import { mainProcessState } from '../main-process-state'
import { registerUpdaterService } from '../../updater/updater-service-slot'
import {
  consumeQuitAndStopAllSessionsRequest,
  getAppMenuQuitHandlers,
  quitAfterRendererStoppedAllSessions,
  quitAndStopAllSessionsFromUserCommand,
  setMainWindowOpener
} from './main-window-actions'

function fakeWindow(): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the BrowserWindow surface exercised by main-window-actions
  return {
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    isAlwaysOnTop: () => false,
    show: vi.fn(),
    showInactive: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    close: vi.fn(),
    webContents: { id: 7, send: vi.fn(), isDestroyed: () => false }
  } as unknown as BrowserWindow
}

describe("Quit Completely... in a profile's serve (fork)", () => {
  beforeEach(() => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
    vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
    vi.stubEnv('ORCA_E2E_HEADLESS', '')
    mainProcessState.isServeMode = true
    mainProcessState.mainWindow = null
    h.profileServe = false
    h.confirm.mockClear()
    h.quitServe.mockClear()
    registerUpdaterService({
      getUpdateStatus: () => ({ state: 'idle' }),
      isQuittingForUpdate: () => false,
      isNativeUpdateInstallUnderWay: () => false,
      applyTeamPolicyBeforeQuit: () => {},
      applyAutomaticUpdatesSetting: () => {}
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    mainProcessState.isServeMode = false
    mainProcessState.mainWindow = null
  })

  it('shows only in a profile serve, next to Quit, which keeps closing only the windows', () => {
    expect(Object.keys(getAppMenuQuitHandlers())).toEqual(['onQuit'])
    h.profileServe = true
    expect(Object.keys(getAppMenuQuitHandlers()).sort()).toEqual([
      'onQuit',
      'onQuitAndStopAllSessions'
    ])
  })

  it('opens a window for Kill all, asks with the server text, and ends by stopping the serve', async () => {
    h.profileServe = true
    h.confirm.mockResolvedValueOnce(true)
    const window = fakeWindow()
    setMainWindowOpener(() => {
      mainProcessState.mainWindow = window
      return window
    })
    quitAndStopAllSessionsFromUserCommand()
    expect(mainProcessState.mainWindow).toBe(window)
    expect(h.confirm).toHaveBeenCalledWith(expect.any(Function), true)
    await vi.waitFor(() =>
      expect(window.webContents.send).toHaveBeenCalledWith('ui:quitAndStopAllSessions')
    )
    expect(consumeQuitAndStopAllSessionsRequest(7)).toBe(true)
    expect(await quitAfterRendererStoppedAllSessions(7)).toBe(true)
    expect(h.quitServe).toHaveBeenCalledTimes(1)
  })

  it('does nothing in any other serve', () => {
    quitAndStopAllSessionsFromUserCommand()
    expect(h.confirm).not.toHaveBeenCalled()
  })
})
