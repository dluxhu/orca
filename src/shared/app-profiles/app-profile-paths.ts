// App profiles: one Orca app per profile on macOS. See docs/fork/profiles-design.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { IconStyle } from '../icon-badger/badger'

/** The marker in a profile's userData. serve and orcad find the profile through it. */
export const APP_PROFILE_MARKER = 'orca-app-profile.json'
export const APP_PROFILES_REGISTRY = 'profiles.json'
/** The Info.plist key that makes a bundle a profile app. */
export const APP_PROFILE_PLIST_ID_KEY = 'OrcaAppProfileId'
/** Info.plist key for a test root. `orca profiles create --pin-root` writes it. */
export const APP_PROFILE_PLIST_ROOT_KEY = 'OrcaAppProfilesRoot'
/** Overrides the folder that holds profiles.json and the profile userData folders. */
export const APP_PROFILES_ROOT_ENV = 'ORCA_PROFILES_ROOT'
/** Overrides the folder that holds the profile apps. */
export const APP_PROFILES_APPS_DIR_ENV = 'ORCA_PROFILES_APPS_DIR'
/**
 * In a profile's userData while its serve shows a window: that serve's pid. The Profile Manager's
 * "Open"; the Dock tile no longer tells, as a profile's serve keeps it without a window.
 */
export const PROFILE_WINDOW_FILE = 'profile-window-open'

/** The source of the profile icon: a badge character, an uploaded badge image or an uploaded icon. */
export type AppProfileIcon =
  // color: #rrggbb; none is APP_PROFILE_BADGE_COLOR.
  | { kind: 'badge'; text: string; style: IconStyle; color?: string }
  | { kind: 'image'; style: IconStyle }
  | { kind: 'file' }

export {
  APP_PROFILE_BADGE_COLOR,
  APP_PROFILE_BADGE_FILE,
  APP_PROFILE_ICON_FILE
} from './app-profile-icon-files'

export type AppProfileEntry = {
  id: string
  name: string
  bundleId: string
  appPath: string
  userDataPath: string
  port: number
  icon?: AppProfileIcon
  createdAt: number
}

export type AppProfileRegistry = {
  version: 1
  defaultAppPath: string
  urlHandler: { mode: 'ask' } | { mode: 'profile'; profileId: string }
  profiles: AppProfileEntry[]
}

export function appProfilesRoot(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env[APP_PROFILES_ROOT_ENV] || join(home, 'Library', 'Application Support', 'Orca Profiles')
}

export function appProfilesAppsDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env[APP_PROFILES_APPS_DIR_ENV] || join(home, 'Applications', 'Orca Profiles')
}

/** The profile id in a userData folder, or null when the folder is not a profile's. */
export function readAppProfileMarker(userDataPath: string): string | null {
  try {
    const { id }: { id?: unknown } = JSON.parse(
      readFileSync(join(userDataPath, APP_PROFILE_MARKER), 'utf8')
    )
    return typeof id === 'string' && id.length > 0 ? id : null
  } catch {
    return null
  }
}

/** Writes the marker when it is missing. serve and orcad find the profile only through it. */
export function ensureAppProfileMarker(userDataPath: string, id: string): void {
  const marker = join(userDataPath, APP_PROFILE_MARKER)
  if (!existsSync(marker)) {
    mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
    writeFileSync(marker, `${JSON.stringify({ id })}\n`)
  }
}

export function readAppProfileRegistry(root: string): AppProfileRegistry | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Orca writes this file; a missing or broken one is caught.
    return JSON.parse(readFileSync(join(root, APP_PROFILES_REGISTRY), 'utf8')) as AppProfileRegistry
  } catch {
    return null
  }
}

/** One `<string>` value of a top-level key in an XML Info.plist. */
export function readPlistString(xml: string, key: string): string | null {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)
  return match
    ? match[1]
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&')
    : null
}
