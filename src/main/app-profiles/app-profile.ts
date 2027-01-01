// Which app profile this process runs. See docs/fork/profiles-design.md, section 1.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { FORK_IDENTITY } from '../../shared/fork-identity'
import {
  APP_PROFILE_PLIST_ID_KEY,
  APP_PROFILE_PLIST_ROOT_KEY,
  appProfilesRoot,
  isProfileManagerBundle,
  readAppProfileMarker,
  readPlistString
} from '../../shared/app-profiles/app-profile-paths'
import { appProfileIdError } from '../../shared/app-profiles/app-profile-rules'
import {
  ORCA_HOME_DIR_ENV,
  isAppProfileHomeValue
} from '../../shared/app-profiles/app-profile-homes'

export type AppProfile = {
  id: string
  /** The name that the Dock and the window title show. */
  name: string
  /** The bundle id that macOS uses for this process. */
  bundleId: string
  userDataPath: string
}

export type AppProfileInput = {
  /** The XML Info.plist of the running bundle, or null. */
  plist: string | null
  /** The running bundle. A rename in Finder changes only its file name. */
  bundlePath?: string
  userDataDirArg: string | null
  defaultRoot: string
  readMarker: (userDataPath: string) => string | null
  /** The default app's data folder. A profile never takes it. */
  defaultDataPath?: string
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** True when the folder is missing (it is made inside the root) or resolves inside the root. */
function staysInRoot(path: string, root: string): boolean {
  try {
    return realpathSync(path).startsWith(`${realpathSync(root)}${sep}`)
  } catch {
    return true
  }
}

/** Order: the bundle's own profile id, then the marker in --user-data-dir. */
export function resolveAppProfile(input: AppProfileInput): AppProfile | null {
  const plistId = input.plist ? readPlistString(input.plist, APP_PROFILE_PLIST_ID_KEY) : null
  if (input.plist && plistId) {
    const root = readPlistString(input.plist, APP_PROFILE_PLIST_ROOT_KEY) ?? input.defaultRoot
    // Info.plist is plain data: an id such as "../orca" must never point at another app's data.
    if (appProfileIdError(plistId, []) !== null) {
      throw new Error(`This app has a profile id that Orca does not accept: "${plistId}".`)
    }
    const userDataPath = input.userDataDirArg ?? join(root, plistId)
    // OrcaAppProfilesRoot is plain data too: never the default app's data, never a folder that
    // is not this profile's. `orca profiles create` writes the marker first.
    const defaultData =
      input.defaultDataPath ?? join(homedir(), 'Library', 'Application Support', 'orca')
    if (
      input.userDataDirArg === null &&
      resolve(userDataPath).toLowerCase() === resolve(defaultData).toLowerCase()
    ) {
      throw new Error(`The profile "${plistId}" points at the default app's data: ${userDataPath}.`)
    }
    if (input.userDataDirArg === null && !staysInRoot(userDataPath, root)) {
      throw new Error(
        `The data folder of the profile "${plistId}" is outside ${root}: ${userDataPath}.`
      )
    }
    const markerId = input.readMarker(userDataPath)
    // A given folder must carry this profile's marker: a profile app must never take, and mark,
    // the default folder or another profile's folder.
    if (
      markerId ? markerId !== plistId : input.userDataDirArg !== null || pathExists(userDataPath)
    ) {
      throw new Error(
        `This app is the profile "${plistId}", but ${userDataPath} is ${markerId ? `the profile "${markerId}"` : 'not this profile'}.`
      )
    }
    return {
      id: plistId,
      // The file name: a rename in Finder does not change Info.plist (its signature seals it).
      name: input.bundlePath
        ? basename(input.bundlePath, '.app')
        : (readPlistString(input.plist, 'CFBundleDisplayName') ?? plistId),
      bundleId: readPlistString(input.plist, 'CFBundleIdentifier') ?? FORK_IDENTITY.appId,
      userDataPath
    }
  }
  const markerId = input.userDataDirArg ? input.readMarker(input.userDataDirArg) : null
  if (input.userDataDirArg && markerId) {
    // The default app's executable serves a profile: the process keeps the default identity.
    return {
      id: markerId,
      name: FORK_IDENTITY.productName,
      bundleId: FORK_IDENTITY.appId,
      userDataPath: input.userDataDirArg
    }
  }
  return null
}

let ownInfoPlist: string | null | undefined

/** This bundle's Info.plist, read once: the profile start reads it first, before ready. */
function readOwnInfoPlist(): string | null {
  if (ownInfoPlist === undefined) {
    try {
      ownInfoPlist = readFileSync(join(dirname(process.execPath), '..', 'Info.plist'), 'utf8')
    } catch {
      ownInfoPlist = null
    }
  }
  return ownInfoPlist
}

let resolved: AppProfile | null | undefined

// No electron import: orcad bundles this module too. Electron takes switches only as --name=value.
function userDataDirArg(): string | null {
  const arg = process.argv.find((value) => value.startsWith('--user-data-dir='))
  return arg ? arg.slice('--user-data-dir='.length) || null : null
}

/** The profile of this process, or null for the default app. Only packaged macOS Electron has profiles. */
export function getAppProfile(): AppProfile | null {
  if (resolved === undefined) {
    const packagedElectron = Boolean(process.versions.electron) && !process.defaultApp
    resolved =
      process.platform === 'darwin' && packagedElectron
        ? resolveAppProfile({
            plist: readOwnInfoPlist(),
            bundlePath: resolve(dirname(process.execPath), '..', '..'),
            userDataDirArg: userDataDirArg(),
            defaultRoot: appProfilesRoot(),
            readMarker: readAppProfileMarker
          })
        : null
  }
  return resolved
}

let profileManagerApp: boolean | undefined

/** True in the Profile Manager app, the nested bundle that the release build makes. */
export function isProfileManagerApp(): boolean {
  if (profileManagerApp === undefined) {
    profileManagerApp =
      process.platform === 'darwin' &&
      Boolean(process.versions.electron) &&
      !process.defaultApp &&
      isProfileManagerBundle(readOwnInfoPlist(), resolve(dirname(process.execPath), '..', '..'))
  }
  return profileManagerApp
}

/** The CFBundleDisplayName of this app's bundle, or null (afterPack writes it for the Profile Manager). */
export function ownBundleDisplayName(): string | null {
  const plist = readOwnInfoPlist()
  return plist ? readPlistString(plist, 'CFBundleDisplayName') : null
}

/**
 * The default app: this app, or the app that the links of a profile or the Profile Manager point
 * into. Through app.asar.unpacked: Electron 45 reads no asar archive through a link.
 */
export async function ownDefaultAppPath(): Promise<string> {
  if (getAppProfile() === null && !isProfileManagerApp()) {
    return resolve(dirname(process.execPath), '..', '..')
  }
  return resolve(await realpath(join(process.resourcesPath, 'app.asar.unpacked')), '..', '..', '..')
}

/**
 * The plain Electron Helper of the app that holds the real app.asar (the default app for a profile
 * app), or null. Its Resources/app.asar.unpacked is a link into that app.
 */
export function defaultAppHelperExecutable(resourcesPath: string): string | null {
  try {
    const contents = dirname(dirname(realpathSync(join(resourcesPath, 'app.asar.unpacked'))))
    const name = readPlistString(readFileSync(join(contents, 'Info.plist'), 'utf8'), 'CFBundleName')
    const helper = join(
      contents,
      'Frameworks',
      `${name} Helper.app`,
      'Contents',
      'MacOS',
      `${name} Helper`
    )
    return name && existsSync(helper) ? helper : null
  } catch {
    return null
  }
}

/**
 * The executable for a profile app's forked computer-use sidecar: the default app's Helper. A
 * release Computer Use helper accepts only a peer signed by its own team, and a profile app's own
 * Helper is signed ad hoc. Undefined (Electron's own Helper) in the default app.
 */
export function profileComputerSidecarExecPath(): string | undefined {
  if (!getAppProfile() || !process.resourcesPath) {
    return undefined
  }
  return defaultAppHelperExecutable(process.resourcesPath) ?? undefined
}

/** The name and bundle id of the running app. Use it in place of the build-time FORK_IDENTITY. */
export function runtimeAppIdentity(): { productName: string; appId: string } {
  const profile = getAppProfile()
  return profile
    ? { productName: profile.name, appId: profile.bundleId }
    : { productName: FORK_IDENTITY.productName, appId: FORK_IDENTITY.appId }
}

/**
 * True in a profile app, and in any process (orcad too) that serves a profile's userData.
 * Such a process installs no managed hooks (the hook commands use the `.orca` folder in HOME)
 * and changes no config of the agents that stay on the real home. Each such process sets
 * ORCA_HOME_DIR before any module loads (the banner, `orcad`, the CLI); the default app clears it.
 */
export function isAppProfileRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return isAppProfileHomeValue(env[ORCA_HOME_DIR_ENV], env)
}
