// Updates with app profiles. A profile app runs the default app's code through its links, so only
// the default app installs an update, and only once every profile app is closed. A profile app
// checks for a newer release and opens the default app, which offers it. See
// docs/fork/profiles-design.md, section 7.
import { runProcess } from '@orca/process-host'
import { app } from 'electron'
import {
  hasAppProfiles,
  readAppProfileRegistry,
  UPDATE_CHECK_ARG
} from '../../shared/app-profiles/app-profile-paths'
import type { AppProfileReply, AppProfileRow } from '../../shared/app-profiles/app-profile-rules'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import { translateMain } from '../i18n/main-i18n'
import { showMessageBoxOnMainWindow } from '../startup/main-window/main-window-actions'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '../updater/lifecycle/updater-state'
import { compareVersions } from '../updater/releases/updater-fallback'
import { fetchLatestStableReleaseTag } from '../updater/releases/updater-latest-stable-release'
import { loadUpdaterService } from '../updater/updater-service-slot'
import { getAppProfile } from './app-profile'
import { DEFAULT_APP_ID } from './app-profile-serve-start'
import { readAppProfilesState } from './profile-manager'
import { profilesRoot } from './profile-manager-cli'
import { changeProfileServe } from './profile-manager-serve'

/** A profile app's Quit Completely asks first, so this leaves a person time to answer. */
const CLOSE_WAIT_MS = 60_000
const CLOSE_POLL_MS = 1_000
const FIRST_CHECK_DELAY_MS = 60_000

export type CloseForUpdateResult =
  | { kind: 'closed' }
  | { kind: 'later' }
  | { kind: 'open'; names: string[] }

export type CloseForUpdateDeps = {
  list: () => Promise<readonly AppProfileRow[]>
  ask: (names: readonly string[]) => Promise<boolean>
  stop: (row: AppProfileRow, rows: readonly AppProfileRow[]) => Promise<AppProfileReply>
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

/** Profile apps whose app or server runs: both run the default app's code. */
function openProfiles(rows: readonly AppProfileRow[]): AppProfileRow[] {
  return rows.filter((row) => row.id !== DEFAULT_APP_ID && row.state !== 'stopped')
}

/**
 * Before the default app installs: asks once to close the profile apps that run, then runs each
 * one's Quit Completely and waits until all are stopped. "open" names the ones still running.
 */
export async function closeAppProfilesForUpdate(
  deps: CloseForUpdateDeps
): Promise<CloseForUpdateResult> {
  const rows = await deps.list()
  const open = openProfiles(rows)
  if (open.length === 0) {
    return { kind: 'closed' }
  }
  if (!(await deps.ask(open.map((row) => row.name)))) {
    return { kind: 'later' }
  }
  // A failed request shows up below: that app is still running.
  await Promise.all(open.map((row) => deps.stop(row, rows)))
  const sleep = deps.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)))
  let left = open
  for (let waited = 0; waited < (deps.waitMs ?? CLOSE_WAIT_MS); waited += CLOSE_POLL_MS) {
    await sleep(CLOSE_POLL_MS)
    left = openProfiles(await deps.list())
    if (left.length === 0) {
      return { kind: 'closed' }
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
      'These profile apps run Orca and must close before the update: {{names}}. Each one asks, then stops its terminals and agents.',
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

/** The default app's step before an install; "closed" at once without running profile apps. */
export function closeRunningAppProfilesForUpdate(): Promise<CloseForUpdateResult> {
  if (getAppProfile() || !hasAppProfiles()) {
    return Promise.resolve({ kind: 'closed' })
  }
  return closeAppProfilesForUpdate({
    list: async () => (await readAppProfilesState()).rows,
    ask: askCloseForUpdate,
    stop: (row, rows) => changeProfileServe({ kind: 'stop', id: row.id }, rows)
  })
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
  currentVersion: string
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
    const tag = await deps.latestTag(deps.currentVersion)
    const version = tag ? normalizeTagToVersion(tag) : null
    const appPath = deps.defaultAppPath()
    if (!version || !appPath || version === openedFor) {
      return false
    }
    if (compareVersions(version, deps.currentVersion) <= 0) {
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

let profileCheckStarted = false

/** Starts the profile app's check: a minute after ready, then as often as the default app checks. */
export function startProfileUpdateCheck(): void {
  if (profileCheckStarted || !app.isPackaged || !getAppProfile()) {
    return
  }
  profileCheckStarted = true
  const check = createProfileUpdateCheck({
    currentVersion: app.getVersion(),
    latestTag: async (current) => (await fetchLatestStableReleaseTag(current)).tag,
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
