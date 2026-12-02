// The start of a profile app, before the instance locks. See docs/fork/profiles-design.md, section 1.
import { app } from 'electron'
import { ensureAppProfileMarker } from '../../shared/app-profiles/app-profile-paths'
import { getAppProfile, type AppProfile } from './app-profile'
import { refreshOutdatedProfileApp } from './app-profile-refresh'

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

/**
 * The profile app's check before the instance locks; true when this start ends here. A running
 * serve of the profile then holds the locks, and the second start opens its window in that serve.
 */
export function endsProfileStart(profile: AppProfile | null, serveMode: boolean): boolean {
  // A running server keeps its mapped runtime while the bundle changes.
  return profile !== null && refreshOutdatedProfileApp(profile.userDataPath, serveMode)
}
