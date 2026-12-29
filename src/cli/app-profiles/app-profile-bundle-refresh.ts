// The refresh of a profile app after an Orca update: docs/fork/profiles-design.md, section 7.
import { errorMessage } from '../../shared/errors/error-message'
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  APP_PROFILE_PLIST_ID_KEY,
  APP_PROFILE_PLIST_ROOT_KEY,
  readAppProfileMarker,
  readPlistString
} from '../../shared/app-profiles/app-profile-paths'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  APP_PROFILE_TEMPLATE_KEY,
  buildProfileBundle,
  exists,
  PROFILE_LOADER_DIR,
  templateKeyOf
} from './app-profile-bundle'
import type { RunTool } from './app-profile-create'
import { setFinderIcon, writeBundleIcon } from './app-profile-bundle-icon'
import {
  announceHandoff,
  isHandoffPending,
  lockProfileKeychain,
  KEYCHAIN_BLOCKED,
  restorePrevious,
  settleHandoff,
  stillPrevious,
  type HandoffOutcome,
  type TakeKey
} from './app-profile-keychain-handoff'
import { APP_PROFILE_ICON_FILE } from '../../shared/app-profiles/app-profile-icon-files'

const PRE_REFRESH = '.pre-refresh'
/** A refresh takes seconds; an older staging folder is from one that stopped. */
const STAGING_MAX_AGE_MS = 10 * 60_000

const versionOf = (plist: string): string | null => {
  const short = readPlistString(plist, 'CFBundleShortVersionString')
  const build = readPlistString(plist, 'CFBundleVersion')
  return short === null && build === null ? null : `${short ?? ''} (${build ?? ''})`
}

function readIcon(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch {
    return null
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The profile id in a bundle's Info.plist, or null. */
export function profileIdOf(bundle: string): string | null {
  const plist = readText(join(bundle, 'Contents', 'Info.plist'))
  return plist === null ? null : readPlistString(plist, APP_PROFILE_PLIST_ID_KEY)
}

/** The previous bundle that a refresh keeps until the new one has started. */
export function preRefreshPathOf(appPath: string): string {
  return `${appPath}${PRE_REFRESH}`
}

/**
 * The previous bundles of the profile `id` that refreshes left in `appsDir`, newest first. The
 * profile id in their Info.plist finds them: a Finder rename changes the app's file name.
 */
export function preRefreshLeftoversOf(appsDir: string, id: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(appsDir)
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.endsWith(`.app${PRE_REFRESH}`))
    .map((entry) => join(appsDir, entry))
    .filter((path) => profileIdOf(path) === id)
    .sort((a, b) => lstatSync(b).mtimeMs - lstatSync(a).mtimeMs)
}

/** Removes the previous bundles of the profile: rename and remove call it. A link goes, not its target. */
export function removePreRefreshLeftovers(appsDir: string, id: string): void {
  for (const path of preRefreshLeftoversOf(appsDir, id)) {
    rmSync(path, { recursive: true, force: true })
  }
}

/**
 * When `appsDir` holds no live bundle of the profile `id` (a refresh stopped between its two
 * renames), its newest previous bundle goes back in place. With a live bundle, `removeOld`
 * removes the previous bundles: the profile app does it after its start.
 */
export function settlePreRefresh(appsDir: string, id: string, removeOld = true): void {
  const leftovers = preRefreshLeftoversOf(appsDir, id)
  if (leftovers.length === 0) {
    return
  }
  const entries = readdirSync(appsDir)
  // A refresh of the profile runs now: between its two renames no live bundle exists.
  const runsNow = (entry: string): boolean =>
    entry.startsWith(`.${id}.refresh-`) &&
    lstatSync(join(appsDir, entry)).mtimeMs > Date.now() - STAGING_MAX_AGE_MS
  if (!removeOld && entries.some(runsNow)) {
    return
  }
  const live = entries.some(
    (entry) => entry.endsWith('.app') && profileIdOf(join(appsDir, entry)) === id
  )
  if (!live) {
    const restored = leftovers[0].slice(0, -PRE_REFRESH.length)
    // A link is no bundle to bring back.
    if (!exists(restored) && !lstatSync(leftovers[0]).isSymbolicLink()) {
      renameSync(leftovers[0], restored)
      leftovers.shift()
    }
  }
  if (removeOld) {
    for (const path of leftovers) {
      rmSync(path, { recursive: true, force: true })
    }
  }
}

/** The check of the last start: the default app version and the template key of the copies. */
const checkTextOf = (version: string, key: string | null): string => `${version}\n${key ?? ''}\n`

export type RefreshOptions = {
  /** Keeps the default app version and the key of the last check (see refreshAppProfileBundle). */
  checkFile?: string
  /** The profile's userData. With it the Keychain key goes to the new build (settleHandoff). */
  userDataPath?: string
  take?: TakeKey
  /** No person may be there to answer macOS: without the key, the previous build goes back in place. */
  unattended?: boolean
  /** Only reports whether a refresh is due and changes no bundle: a serve start (section 7). */
  checkOnly?: boolean
}

/**
 * Builds the profile app again from the default app when the template key (templateKeyOf) differs
 * from the one that its own Info.plist records, or when CFBundleName is not the app's file name.
 * The new bundle is a fresh build next to the app (buildProfileBundle, as create makes one), not a
 * copy of the old bundle, so no Finder data of the old bundle can block the signature. Then it is
 * swapped in; the previous bundle stays as <app>.pre-refresh until the next start
 * (settlePreRefresh). The profile's data stays. `checkFile`: a start with the same default app
 * version and key, and complete copies, reads no executables. Returns true when the bundle changed
 * (with `checkOnly`: when it must change). With `userDataPath` one start at a time does this, and
 * the new build takes over the Keychain key.
 */
export function refreshAppProfileBundle(
  appPath: string,
  defaultApp: string,
  run: RunTool,
  options: RefreshOptions = {}
): boolean {
  const { userDataPath } = options
  if (options.checkOnly || !userDataPath) {
    return refreshNow(appPath, defaultApp, run, options)
  }
  const id = profileIdOf(appPath)
  // A start with nothing to do, or only a previous bundle to remove, waits for no other one.
  const due =
    isHandoffPending(userDataPath) ||
    refreshNow(appPath, defaultApp, run, { ...options, checkOnly: true })
  if (!due && id && preRefreshLeftoversOf(dirname(appPath), id).length === 0) {
    return false
  }
  const lock = lockProfileKeychain(userDataPath, false, due ? undefined : 0)
  if (lock === null) {
    if (due) {
      console.warn(
        `[profiles] ${appPath} is in use by another start; it keeps its runtime for now.`
      )
    }
    return false
  }
  try {
    return refreshNow(appPath, defaultApp, run, options, lock)
  } finally {
    closeSync(lock)
  }
}

/** Finishes a handoff that a refresh left; the caller holds `lock` (settleHandoff). */
export function settleProfileHandoff(
  appPath: string,
  defaultApp: string,
  userDataPath: string,
  lock: number,
  options: Pick<RefreshOptions, 'take' | 'unattended'> = {}
): HandoffOutcome {
  const id = profileIdOf(appPath)
  // The default app can serve a profile's folder, but it is no build of the profile app.
  if (isHandoffPending(userDataPath) && (!id || id !== readAppProfileMarker(userDataPath))) {
    throw new RuntimeClientError(
      KEYCHAIN_BLOCKED,
      `The update of this profile's own app is not finished. ${appPath} cannot open its saved logins.`
    )
  }
  const previous = (id && preRefreshLeftoversOf(dirname(appPath), id)[0]) || null
  const outcome = settleHandoff(appPath, previous, defaultApp, userDataPath, lock, options.take)
  if (options.unattended && previous && stillPrevious(outcome)) {
    restorePrevious(appPath, previous, `.${id}.refresh-`)
  }
  return outcome
}

function refreshNow(
  appPath: string,
  defaultApp: string,
  run: RunTool,
  options: RefreshOptions,
  lock: number | null = null
): boolean {
  const ownPlist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8')
  const id = readPlistString(ownPlist, APP_PROFILE_PLIST_ID_KEY)
  if (!id) {
    throw new RuntimeClientError('invalid_argument', `${appPath} is not a profile app.`)
  }
  if (!options.checkOnly) {
    // The previous bundle stays while it is the only build that reads the key.
    if (options.userDataPath && lock !== null) {
      const outcome = settleProfileHandoff(appPath, defaultApp, options.userDataPath, lock, options)
      if (
        isHandoffPending(options.userDataPath) ||
        (options.unattended && stillPrevious(outcome))
      ) {
        return false
      }
    }
    settlePreRefresh(dirname(appPath), id)
  }
  const source = join(defaultApp, 'Contents')
  const target = versionOf(readFileSync(join(source, 'Info.plist'), 'utf8'))
  if (target === null) {
    return false
  }
  const ownKey = readPlistString(ownPlist, APP_PROFILE_TEMPLATE_KEY)
  const executable = readPlistString(ownPlist, 'CFBundleExecutable') ?? ''
  const menuName = readPlistString(ownPlist, 'CFBundleName') ?? ''
  // The copies that a start needs: a bundle without them is checked again. A bundle with no loader
  // has the app.asar link of older releases, which Electron 45 cannot read.
  const complete =
    exists(join(appPath, 'Contents', 'MacOS', executable)) &&
    exists(join(appPath, 'Contents', 'Frameworks', `${menuName} Helper (Renderer).app`)) &&
    exists(join(appPath, 'Contents', 'Resources', PROFILE_LOADER_DIR, 'boot.js'))
  const { checkFile } = options
  if (checkFile && complete && readText(checkFile) === checkTextOf(target, ownKey)) {
    return false
  }
  const templateKey = templateKeyOf(defaultApp, run)
  // A rename changes only the file name (no new signature); the menu-bar name follows here.
  const changed = !complete || templateKey !== ownKey || menuName !== basename(appPath, '.app')
  if (changed && options.checkOnly) {
    // The check file stays: the next start checks again.
    return true
  }
  if (changed && !rebuild(appPath, defaultApp, id, ownPlist, run, options, lock)) {
    return false
  }
  if (checkFile) {
    try {
      writeFileSync(checkFile, checkTextOf(target, templateKey))
    } catch {
      // The next start checks again.
    }
  }
  return changed
}

/** False: the previous build is back in place (RefreshOptions.unattended). */
function rebuild(
  appPath: string,
  defaultApp: string,
  id: string,
  ownPlist: string,
  run: RunTool,
  options: RefreshOptions,
  lock: number | null
): boolean {
  const { userDataPath } = options
  // The file name is the profile name: a rename moves only the bundle.
  const name = basename(appPath, '.app')
  const root = readPlistString(ownPlist, APP_PROFILE_PLIST_ROOT_KEY) ?? undefined
  // Under the lock no other refresh runs: these are from one that stopped.
  const old = readdirSync(dirname(appPath)).filter((entry) => entry.startsWith(`.${id}.refresh-`))
  for (const entry of lock === null ? [] : old) {
    rmSync(join(dirname(appPath), entry), { recursive: true, force: true })
  }
  const staging = mkdtempSync(join(dirname(appPath), `.${id}.refresh-`))
  try {
    const next = join(staging, basename(appPath))
    // The kept icon of the profile: its file goes in before the seal, the Finder icon after it.
    const icon = userDataPath ? readIcon(join(userDataPath, APP_PROFILE_ICON_FILE)) : null
    buildProfileBundle(
      defaultApp,
      next,
      { id, name, root },
      run,
      staging,
      icon ? (contents, plist) => writeBundleIcon(contents, plist, icon) : undefined
    )
    if (icon) {
      // Best effort: the Dock reads the icon file in the seal; the Finder icon is the stopped app's.
      try {
        setFinderIcon(next, icon, run)
      } catch (error) {
        console.warn('[profiles] cannot set the Finder icon of the refreshed app:', error)
      }
    }
    // The live bundle moves to a visible sibling first: staging never holds the only copy.
    const previous = preRefreshPathOf(appPath)
    if (userDataPath) {
      announceHandoff(defaultApp, userDataPath)
    }
    renameSync(appPath, previous)
    try {
      renameSync(next, appPath)
    } catch (error) {
      renameSync(previous, appPath)
      throw error
    }
  } catch (error) {
    throw new RuntimeClientError(
      'profile_refresh_failed',
      `Orca could not update the profile app ${appPath}: ${errorMessage(error)}`
    )
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  if (!userDataPath || lock === null) {
    return true
  }
  const outcome = settleProfileHandoff(appPath, defaultApp, userDataPath, lock, options)
  return !(options.unattended && stillPrevious(outcome))
}
