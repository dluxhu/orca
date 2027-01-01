// Updates with app profiles. A profile app runs the default app's code through its links, so only
// the default app installs an update, and only once every profile app is closed. A profile app
// checks for a newer release and opens the default app, which offers it. See
// docs/fork/profiles-design.md, section 7.
import { runProcess } from '@orca/process-host'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import {
  hasAppProfiles,
  readAppProfileRegistry,
  readPlistString,
  UPDATE_CHECK_ARG
} from '../../shared/app-profiles/app-profile-paths'
import type { AppProfileReply, AppProfileRow } from '../../shared/app-profiles/app-profile-rules'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import { translateMain } from '../i18n/main-i18n'
import { showMessageBoxOnMainWindow } from '../startup/main-window/main-window-actions'
import { restartApp } from '../startup/quit/app-relaunch'
import { isQuittingOrUpdating } from '../startup/quit/installed-bundle-restart'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '../updater/lifecycle/updater-state'
import { compareVersions } from '../updater/releases/updater-fallback'
import { loadUpdaterService } from '../updater/updater-service-slot'
import { isProcessAlive } from '../../cli/app-profiles/app-profile-registry'
import { getAppProfile } from './app-profile'
import { noteForReopen } from './app-profile-reopen'
import { findServeSupervisor, serveSupervisorPid } from './app-profile-serve-restart'
import { DEFAULT_APP_ID } from './app-profile-serve-start'
import { readAppProfilesState } from './profile-manager'
import { profilesRoot } from './profile-manager-cli'
import { changeProfileServe, runtimePid } from './profile-manager-serve'

/** A profile app's Quit Completely asks first, so this leaves a person time to answer. */
const CLOSE_WAIT_MS = 60_000
const CLOSE_POLL_MS = 1_000
const FIRST_CHECK_DELAY_MS = 60_000
const ASK_RESTART_AGAIN_MS = 24 * 60 * 60_000

export type CloseForUpdateResult =
  /** `apps`: the profile apps it closed, as they were before. */
  | { kind: 'closed'; apps: readonly AppProfileRow[] }
  | { kind: 'later' }
  | { kind: 'open'; names: string[] }

export type CloseForUpdateDeps = {
  list: () => Promise<readonly AppProfileRow[]>
  ask: (names: readonly string[]) => Promise<boolean>
  stop: (row: AppProfileRow, rows: readonly AppProfileRow[]) => Promise<AppProfileReply>
  /** The pid of its server, else NaN. */
  pid: (row: AppProfileRow) => Promise<number>
  isAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

/** Profile apps whose app or server runs: both run the default app's code. */
function openProfiles(rows: readonly AppProfileRow[]): AppProfileRow[] {
  return rows.filter((row) => row.id !== DEFAULT_APP_ID && row.state !== 'stopped')
}

/**
 * Before the default app installs: asks once to close the profile apps that run, then runs each
 * one's Quit Completely and waits until all are stopped and their processes have ended. "open"
 * names the ones still running.
 */
export async function closeAppProfilesForUpdate(
  deps: CloseForUpdateDeps
): Promise<CloseForUpdateResult> {
  const rows = await deps.list()
  const open = openProfiles(rows)
  if (open.length === 0) {
    return { kind: 'closed', apps: [] }
  }
  if (!(await deps.ask(open.map((row) => row.name)))) {
    return { kind: 'later' }
  }
  const pids = await Promise.all(open.map(deps.pid))
  // A failed request shows up below: that app is still running.
  await Promise.all(open.map((row) => deps.stop(row, rows)))
  const sleep = deps.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)))
  let left = open
  for (let waited = 0; waited < (deps.waitMs ?? CLOSE_WAIT_MS); waited += CLOSE_POLL_MS) {
    await sleep(CLOSE_POLL_MS)
    left = openProfiles(await deps.list())
    if (left.length === 0) {
      // A server counts as stopped once it clears its runtime file, some time before it ends.
      left = open.filter((_row, index) => (deps.isAlive ?? isProcessAlive)(pids[index]))
    }
    if (left.length === 0) {
      return { kind: 'closed', apps: open }
    }
  }
  return { kind: 'open', names: left.map((row) => row.name) }
}

async function askCloseForUpdate(names: readonly string[]): Promise<boolean> {
  const { response } = await showMessageBoxOnMainWindow({
    type: 'question',
    message: translateMain('profileUpdate.closeTitle', 'Close the profile apps to update Orca?'),
    detail: translateMain(
      'profileUpdate.closeDetail',
      'These profile apps run Orca and must close before the update: {{names}}. Each one asks, then stops its terminals and agents. They open again after the update.',
      { names: names.join(', ') }
    ),
    buttons: [
      translateMain('profileUpdate.closeAndUpdate', 'Close Them and Update'),
      translateMain('profileUpdate.later', 'Later')
    ],
    defaultId: 0,
    cancelId: 1
  })
  return response === 0
}

/**
 * The default app's step before an install; "closed" at once without running profile apps. Then it
 * notes what opens again after the update.
 */
export async function closeRunningAppProfilesForUpdate(): Promise<CloseForUpdateResult> {
  if (getAppProfile()) {
    return { kind: 'closed', apps: [] }
  }
  const result: CloseForUpdateResult = hasAppProfiles()
    ? await closeAppProfilesForUpdate({
        list: async () => (await readAppProfilesState()).rows,
        ask: askCloseForUpdate,
        stop: (row, rows) => changeProfileServe({ kind: 'stop', id: row.id }, rows),
        pid: (row) => runtimePid(row.userDataPath)
      })
    : { kind: 'closed', apps: [] }
  if (result.kind === 'closed') {
    await noteForReopen(result.apps)
  }
  return result
}

/** The default app, started or asked again by a profile app: check for updates as the menu does. */
export function checkForUpdateIfAsked(argv: readonly string[]): void {
  if (getAppProfile() || !argv.includes(UPDATE_CHECK_ARG)) {
    return
  }
  void app
    .whenReady()
    .then(loadUpdaterService)
    .then((updater) => updater.checkForUpdatesFromMenu())
}

export type ProfileUpdateCheckDeps = {
  installedVersion: () => Promise<string>
  latestTag: (currentVersion: string) => Promise<string | null>
  defaultAppPath: () => string | null
  openDefaultApp: (appPath: string) => Promise<void>
}

/**
 * A profile app's check: it never downloads. A newer release opens the default app, which offers
 * it; once per version, so a profile that stays open does not open it each day.
 */
export function createProfileUpdateCheck(deps: ProfileUpdateCheckDeps): () => Promise<boolean> {
  let openedFor: string | null = null
  return async () => {
    const installed = await deps.installedVersion()
    const tag = await deps.latestTag(installed)
    const version = tag ? normalizeTagToVersion(tag) : null
    const appPath = deps.defaultAppPath()
    if (!version || !appPath || version === openedFor) {
      return false
    }
    if (compareVersions(version, installed) <= 0) {
      return false
    }
    await deps.openDefaultApp(appPath)
    openedFor = version
    return true
  }
}

async function openDefaultAppForUpdate(appPath: string): Promise<void> {
  // -n: a running default app gets the argument as a second start; a stopped one starts with it.
  const { code, stderr } = await runProcess({
    program: '/usr/bin/open',
    args: ['-n', '-a', appPath, '--args', UPDATE_CHECK_ARG]
  })
  if (code !== 0) {
    throw new Error(stderr.trim() || `open exited with ${code}`)
  }
}

/** The Orca on disk. A profile's serve that started before an update still runs the older one. */
async function installedVersion(): Promise<string> {
  try {
    // The link into the default app's Resources.
    const resources = dirname(await realpath(join(process.resourcesPath, 'app.asar.unpacked')))
    const plist = await readFile(join(dirname(resources), 'Info.plist'), 'utf8')
    return readPlistString(plist, 'CFBundleShortVersionString') ?? app.getVersion()
  } catch {
    return app.getVersion()
  }
}

async function askRestart(installed: string): Promise<boolean> {
  const { response } = await showMessageBoxOnMainWindow({
    type: 'question',
    message: translateMain('profileUpdate.restartTitle', 'Restart to finish the Orca update?'),
    detail: translateMain(
      'profileUpdate.restartDetail',
      'Orca {{installed}} is installed, but this app still runs {{running}}. A restart closes the window and opens it again. Terminals keep running. Chats that are working stop. They continue by themselves if “Resume running agents on restart” is on in Settings.',
      { installed, running: app.getVersion() }
    ),
    buttons: [
      translateMain('profileUpdate.restartNow', 'Restart Now'),
      translateMain('profileUpdate.later', 'Later')
    ],
    defaultId: 0,
    cancelId: 1
  })
  return response === 0
}

/**
 * While the installed Orca is newer than this serve, a window that gets the focus offers a restart.
 * Also in the default app's own serve. Upstream's prompt does not show there
 * (startInstalledBundleReplacedWatch).
 */
export function offerRestartAfterUpdate(): void {
  void findServeSupervisor()
  let askAgainAt = 0
  app.on('browser-window-focus', () => {
    if (Date.now() < askAgainAt) {
      return
    }
    // Also while this check runs: the dialog itself moves the focus.
    askAgainAt = Date.now() + FIRST_CHECK_DELAY_MS
    void (async () => {
      const installed = await installedVersion()
      if (compareVersions(installed, app.getVersion()) <= 0) {
        return
      }
      // Without a supervisor nothing would start the serve again.
      if (serveSupervisorPid() === null || isQuittingOrUpdating()) {
        return
      }
      askAgainAt = Infinity
      if (await askRestart(installed)) {
        await restartApp('installed-bundle-replaced')
      } else {
        askAgainAt = Date.now() + ASK_RESTART_AGAIN_MS
      }
    })().catch((error: unknown) => console.warn('[profiles] restart after an update:', error))
  })
}

let profileCheckStarted = false

/** Starts the profile app's check: a minute after ready, then as often as the default app checks. */
export function startProfileUpdateCheck(): void {
  if (profileCheckStarted || !app.isPackaged || !getAppProfile()) {
    return
  }
  profileCheckStarted = true
  offerRestartAfterUpdate()
  const check = createProfileUpdateCheck({
    installedVersion,
    latestTag: async (current) => {
      // Every start loads this file; the release check brings a YAML library with it.
      const { fetchLatestStableReleaseTag } =
        await import('../updater/releases/updater-latest-stable-release')
      return (await fetchLatestStableReleaseTag(current)).tag
    },
    defaultAppPath: () => readAppProfileRegistry(profilesRoot())?.defaultAppPath ?? null,
    openDefaultApp: openDefaultAppForUpdate
  })
  const run = (): void => {
    void check().catch((error: unknown) => console.warn('[profiles] update check:', error))
  }
  void app.whenReady().then(() => {
    setTimeout(run, FIRST_CHECK_DELAY_MS).unref()
    setInterval(run, AUTO_UPDATE_CHECK_INTERVAL_MS).unref()
  })
}
