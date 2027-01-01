// The start of a profile app, before the instance locks. See docs/fork/profiles-design.md, section 1.
import { readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { app } from 'electron'
import {
  APP_PROFILE_SETTINGS_SEED,
  APP_SERVE_FILE,
  ensureAppProfileMarker
} from '../../shared/app-profiles/app-profile-paths'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { SERVE_LAUNCHD_LABEL_PREFIX } from '../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { getAppProfile, type AppProfile } from './app-profile'
import { healAppProfileAppPath } from '../../cli/app-profiles/app-profile-registry'
import { serveServiceUnitOf } from '../../cli/app-profiles/app-profile-list'
import { prepareProfileApp } from './app-profile-refresh'
import {
  addJobAttribution,
  APP_STARTED_SERVE_ENV,
  DEFAULT_APP_ID,
  openProfileInServe,
  profileServeJob,
  waitingServePid
} from './app-profile-serve-start'
import { markProfileServe } from './app-profile-dock'
import { isServeStartAfterUpdate } from '../updater/serve-update-handoff'

/** Pins the profile's own userData and writes its marker when it is missing (orcad reads only the marker). */
export function configureAppProfileStartup(isDev: boolean): AppProfile | null {
  const profile = getAppProfile()
  if (!profile) {
    return null
  }
  // With --user-data-dir, the folder already carries this profile's marker (resolveAppProfile).
  if (!isDev && !app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', profile.userDataPath)
    ensureAppProfileMarker(profile.userDataPath, profile.id)
    healRenamedApp(profile)
  }
  // Electron takes the Keychain item name from this name: "orca-<id> Safe Storage".
  // userData is pinned already, so the name does not move it.
  app.setName(`orca-${profile.id}`)
  return profile
}

/** After a rename in Finder, the registry and Orca's own serve unit get the new app path. */
function healRenamedApp(profile: AppProfile): void {
  try {
    healAppProfileAppPath({
      root: dirname(profile.userDataPath),
      id: profile.id,
      appPath: resolve(dirname(process.execPath), '..', '..'),
      unitPath: serveServiceUnitOf(profile.userDataPath, false, homedir()).unitPath
    })
  } catch (error) {
    // The next start tries again; the app works with the old registry path.
    console.warn('[profiles] could not record the new app path:', error)
  }
}

/**
 * Applies the settings that "Copy settings from:" left for a new profile, once. The seed is plain
 * data: only an object applies, only with known settings keys, and a bad seed never stops the start.
 */
export function applyAppProfileSettingsSeed(
  userDataPath: string,
  store: { updateSettings: (updates: Partial<GlobalSettings>) => unknown }
): void {
  const seedPath = join(userDataPath, APP_PROFILE_SETTINGS_SEED)
  let raw: string
  try {
    raw = readFileSync(seedPath, 'utf8')
  } catch {
    return
  }
  try {
    const seed: unknown = JSON.parse(raw)
    if (typeof seed !== 'object' || seed === null || Array.isArray(seed)) {
      throw new Error('the seed is not an object')
    }
    const known = new Set(Object.keys(getDefaultSettings(homedir())))
    const updates = Object.fromEntries(Object.entries(seed).filter(([key]) => known.has(key)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seed holds settings copied from another profile; unknown keys are dropped above.
    store.updateSettings(updates as Partial<GlobalSettings>)
  } catch (error) {
    console.warn('[profiles] the copied settings do not apply:', error)
  } finally {
    rmSync(seedPath, { force: true })
  }
}

/**
 * The profile app's start before the instance locks; true when this start ends here. A profile
 * always runs as its serve: a profile app start (not serve) opens its window in that serve, and
 * starts it when none runs (openProfileInServe).
 */
export function endsProfileStart(profile: AppProfile | null, serveMode: boolean): boolean {
  if (!profile) {
    return endsDefaultAppStart(serveMode)
  }
  if (serveMode && waitingServePid(profile.userDataPath) !== '') {
    // The supervisor waits and tries again, and does not count this exit as a crash.
    console.error('[profile] The server does not start: another one of this profile still starts.')
    app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
    return true
  }
  // A running server keeps its mapped runtime while the bundle changes.
  const refreshed = prepareProfileApp(profile.userDataPath, serveMode)
  if (refreshed === null) {
    return true
  }
  if (serveMode) {
    const job = profileServeJob(profile.userDataPath)
    markProfileServe(job)
    // A profile always runs as its serve, so its serve checks for updates; loaded late, off the start.
    void import('./app-profile-update').then((update) => update.startProfileUpdateCheck())
    void addJobAttribution(job.unitPath, profile.bundleId).catch((error: unknown) =>
      console.warn('[profiles] Login Items attribution:', error)
    )
    return false
  }
  if (!app.isPackaged) {
    return false
  }
  openProfileInServe(profile, refreshed)
  return true
}

/**
 * The default app's own serve: one that an app start started (APP_STARTED_SERVE_ENV), or its
 * "Restart service at login" job (launchd names the job in XPC_SERVICE_NAME). Any other default
 * serve, such as one that another launch agent or a terminal runs, keeps upstream's behaviour.
 */
export function isDefaultAppOwnServe(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[APP_STARTED_SERVE_ENV] === '1' || env.XPC_SERVICE_NAME === SERVE_LAUNCHD_LABEL_PREFIX
}

/**
 * The default app runs as its serve too on macOS (dlux, item 82): an app start opens its window in
 * the serve that holds the default userData (also one the app did not start), else starts one.
 * Starts with their own data folder, background and test starts stay desktop apps.
 */
function endsDefaultAppStart(serveMode: boolean): boolean {
  if (process.platform !== 'darwin' || !app.isPackaged) {
    return false
  }
  if (serveMode) {
    if (isDefaultAppOwnServe()) {
      const appStarted = process.env[APP_STARTED_SERVE_ENV] === '1'
      // Its children are not the app's serve.
      delete process.env[APP_STARTED_SERVE_ENV]
      markProfileServe(profileServeJob(getCanonicalUserDataPath(), homedir(), true), appStarted)
      void writeFile(join(getCanonicalUserDataPath(), APP_SERVE_FILE), String(process.pid)).catch(
        (error: unknown) => console.warn('[profiles] app serve marker:', error)
      )
      void import('./app-profile-update').then((update) => update.offerRestartAfterUpdate())
      // Read now: the supervisor removes the handoff once this serve is ready.
      const afterUpdate = isServeStartAfterUpdate()
      void import('./app-profile-reopen')
        .then((reopen) => reopen.reopenAfterUpdate(afterUpdate))
        .catch((error: unknown) => console.warn('[profiles] reopen after an update:', error))
    }
    return false
  }
  // Background and test-harness starts (isBackgroundLaunch covers ORCA_E2E_HEADLESS/HEADFUL) stay desktop apps.
  if (isBackgroundLaunch() || app.commandLine.hasSwitch('user-data-dir')) {
    return false
  }
  return openProfileInServe({ id: DEFAULT_APP_ID, userDataPath: getCanonicalUserDataPath() }, false)
}
