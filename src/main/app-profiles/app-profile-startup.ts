// The start of a profile app, before the instance locks. See docs/fork/profiles-design.md, section 1.
import { app } from 'electron'
import { ensureAppProfileMarker } from '../../shared/app-profiles/app-profile-paths'
import { getAppProfile, type AppProfile } from './app-profile'
import { refreshOutdatedProfileApp } from './app-profile-refresh'
import { addJobAttribution, openProfileInServe, profileServeJob } from './app-profile-serve-start'
import { migrateKeepRunning } from './app-profile-quit'
import { markProfileServe } from './app-profile-dock'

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
 * The profile app's start before the instance locks; true when this start ends here. A profile
 * always runs as its serve: a profile app start (not serve) opens its window in that serve, and
 * starts it when none runs (openProfileInServe).
 */
export function endsProfileStart(profile: AppProfile | null, serveMode: boolean): boolean {
  if (!profile) {
    return false
  }
  void migrateKeepRunning(
    profile.userDataPath,
    profileServeJob(profile.userDataPath).unitPath
  ).catch((error: unknown) =>
    console.warn('[profiles] Keep running in the background migration:', error)
  )
  // A running server keeps its mapped runtime while the bundle changes.
  const refreshed = refreshOutdatedProfileApp(profile.userDataPath, serveMode)
  if (serveMode) {
    markProfileServe()
    void addJobAttribution(profileServeJob(profile.userDataPath).unitPath, profile.bundleId).catch(
      (error: unknown) => console.warn('[profiles] Login Items attribution:', error)
    )
    return false
  }
  if (!app.isPackaged) {
    return false
  }
  openProfileInServe(profile, refreshed)
  return true
}
