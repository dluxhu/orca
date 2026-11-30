// The start of a profile app, before the instance locks. See docs/fork/profiles-design.md, section 1.
import { app } from 'electron'
import { ensureAppProfileMarker } from '../../shared/app-profiles/app-profile-paths'
import { getAppProfile, type AppProfile } from './app-profile'
import { refreshOutdatedProfileApp } from './app-profile-refresh'
import { takeProfileFromServer } from './app-profile-serve-exclusion'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'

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
  }
  // Electron takes the Keychain item name from this name: "orca-<id> Safe Storage".
  // userData is pinned already, so the name does not move it.
  app.setName(`orca-${profile.id}`)
  return profile
}

/** The profile app's checks before the instance locks; true when this start ends here. */
export function endsProfileStart(
  profile: AppProfile | null,
  serveMode: boolean,
  userDataPath: () => string
): boolean {
  if (!profile) {
    return false
  }
  // Before the server check: a running server keeps its mapped runtime while the bundle changes.
  if (refreshOutdatedProfileApp(profile.userDataPath, serveMode)) {
    return true
  }
  // Before the instance locks: an Electron serve holds the same locks.
  if (!serveMode && !takeProfileFromServer(userDataPath())) {
    app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
    return true
  }
  return false
}
