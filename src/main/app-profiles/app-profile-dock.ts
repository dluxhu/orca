// A profile's serve keeps its Dock tile while it runs without a window. See
// docs/fork/profiles-design.md, section 4.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, Menu, type BrowserWindow } from 'electron'
import { PROFILE_WINDOW_FILE } from '../../shared/app-profiles/app-profile-paths'
import { translateMain } from '../i18n/main-i18n'
import { quitProcess } from '../startup/quit/process-quit-request'
import { quitAndStopAllSessionsMenuText } from '../menu/app-menu-quit-item'
import {
  runServeServiceManager,
  type ServeServiceRun
} from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type { ProfileServeJob } from './app-profile-serve-start'

let profileServe = false
let appStartedServe = false
let loginJob: Pick<ProfileServeJob, 'target'> | null = null

/**
 * Set once at the start of a profile's serve, or of the default app's own serve (endsProfileStart).
 * `job`: the profile's "Restart service at login" job. `appStarted`: an app start started this
 * default app's serve.
 */
export function markProfileServe(job: Pick<ProfileServeJob, 'target'>, appStarted = false): void {
  profileServe = true
  loginJob = job
  appStartedServe = appStarted
}

/** The default app's serve that an app start started: it listens like the desktop app. */
export function isAppStartedServe(): boolean {
  return appStartedServe
}

/**
 * True in a profile's serve. It keeps its Dock tile and running dot with no window open (owner,
 * phase 3), so a click on the tile opens a window in it; any other serve hides the tile then
 * (#16061). Its Quit Completely... also stops the serve (owner, 2026-12-05).
 */
export function isProfileServe(): boolean {
  return profileServe
}

/**
 * The Dock tile of a profile's serve, which starts windowless as an accessory app: the regular
 * policy brings the tile back without dock.show(), which would take the foreground. Its menu: Open
 * Window, and upstream's Quit Completely... (every terminal session and the serve stop; the
 * settings stay).
 */
export function installProfileDockMenu(
  openWindow: () => void,
  getWindow: () => BrowserWindow | null,
  quitCompletely: () => void,
  target: Pick<typeof app, 'setActivationPolicy'> & { dock?: Pick<Electron.Dock, 'setMenu'> } = app
): boolean {
  const dock = target.dock
  if (!profileServe || !dock) {
    return false
  }
  target.setActivationPolicy('regular')
  dock.setMenu(
    Menu.buildFromTemplate([
      {
        label: translateMain('menu.profileDockOpenWindow', 'Open Window'),
        click: () => {
          const window = getWindow()
          if (window && !window.isDestroyed()) {
            window.show()
            window.focus()
          } else {
            openWindow()
          }
        }
      },
      { ...quitAndStopAllSessionsMenuText(), click: () => quitCompletely() }
    ])
  )
  return true
}

/** A profile's serve notes whether it shows a window, for the Profile Manager (PROFILE_WINDOW_FILE). */
export function recordProfileWindow(open: boolean, userDataPath = app.getPath('userData')): void {
  if (!profileServe) {
    return
  }
  const file = join(userDataPath, PROFILE_WINDOW_FILE)
  void (open ? writeFile(file, String(process.pid)) : rm(file, { force: true })).catch(
    (error: unknown) => console.warn('[profiles] window marker:', error)
  )
}

/** Notes the serve's window until the last one closes. */
export function trackProfileWindow(window: BrowserWindow, hasWindow: () => boolean): void {
  recordProfileWindow(true)
  window.on('closed', () => {
    if (!hasWindow()) {
      recordProfileWindow(false)
    }
  })
}

/**
 * The process that stops a serve: its `serve --supervise` parent, which starts an exited serve
 * again unless it is stopped itself, else the serve (one started by hand).
 */
export async function serveStopTarget(pid: number, run: ServeServiceRun): Promise<number> {
  const parent = Number((await run('/bin/ps', ['-o', 'ppid=', '-p', String(pid)])).out.trim())
  if (!(parent > 1)) {
    return pid
  }
  const command = (await run('/bin/ps', ['-o', 'command=', '-p', String(parent)])).out
  return / serve( .*)? --supervise/.test(command) ? parent : pid
}

/**
 * The end of Quit Completely... in a profile's serve, once every terminal session stopped (owner,
 * 2026-12-03 and 2026-12-05): the windows close and the serve stops. A supervised serve stops
 * through its supervisor, so it does not start again; plain Quit only closes the windows
 * (upstream #15537). The login job is unloaded first: its supervisor may wait in standby while
 * another Orca holds the profile, and would start a new serve once this one quits (dlux,
 * 2026-12-12). launchd loads it again at the next login, and an app start loads it
 * (startProfileServe).
 */
export async function quitServeCompletely(
  deps: { run?: ServeServiceRun; kill?: (pid: number) => void; quit?: () => void } = {}
): Promise<void> {
  const run = deps.run ?? runServeServiceManager
  if (loginJob) {
    // Fails harmlessly when Restart service at login is off or the job is not loaded.
    await run('/bin/launchctl', ['bootout', loginJob.target])
  }
  const target = await serveStopTarget(process.pid, run)
  if (target === process.pid) {
    ;(deps.quit ?? quitProcess)()
    return
  }
  ;(deps.kill ?? ((supervisor: number) => process.kill(supervisor, 'SIGTERM')))(target)
}
