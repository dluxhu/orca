// Fork patch (app profiles): what a profile's serve service unit carries. See
// docs/fork/profiles-design.md, section 4.
import { dirname } from 'node:path'
import {
  readAppProfileMarker,
  readAppProfileRegistry
} from '../../shared/app-profiles/app-profile-paths'
import { APP_PROFILE_HOME_ENV_KEYS } from '../../shared/app-profiles/app-profile-homes'

// The service manager starts the unit with the login HOME. A profile's server must see the
// same home and agent folders as the profile's terminal, or it writes to the shared ones.
const APP_PROFILE_SERVICE_ENV_KEYS = ['HOME', 'ORCA_PROFILES_ROOT', ...APP_PROFILE_HOME_ENV_KEYS]

export function appProfileServiceEnv(
  userDataPath: string,
  env: NodeJS.ProcessEnv
): Record<string, string> {
  if (readAppProfileMarker(userDataPath) === null) {
    return {}
  }
  return Object.fromEntries(
    APP_PROFILE_SERVICE_ENV_KEYS.flatMap((key) => (env[key] ? [[key, env[key]]] : []))
  )
}

/** The profile app of this userData, which Login Items lists its job under. */
export function appProfileBundleIds(userDataPath: string): string[] {
  const id = readAppProfileMarker(userDataPath)
  const entry = id
    ? readAppProfileRegistry(dirname(userDataPath))?.profiles.find((profile) => profile.id === id)
    : undefined
  return entry ? [entry.bundleId] : []
}
