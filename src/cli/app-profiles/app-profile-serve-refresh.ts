// `orca serve` of a profile updates the profile app before it starts the server from it:
// docs/fork/profiles-design.md, section 7.
import { join } from 'node:path'
import { readAppProfileMarker } from '../../shared/app-profiles/app-profile-paths'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { errorMessage } from '../../shared/errors/error-message'
import { defaultAppOf, runTool } from './app-profile-create'
import { profileIdOf, refreshAppProfileBundle } from './app-profile-bundle-refresh'
import { KEYCHAIN_BLOCKED } from './app-profile-keychain-handoff'

/**
 * After an Orca update a server-only profile gets the new runtime too; a failure keeps the old one.
 * Returns the exit code of a serve that must not start now (settleHandoff), else null.
 */
export function refreshServingProfileApp(bundle: string, userDataPath: string): number | null {
  // The default app can serve a profile's folder too.
  if (profileIdOf(bundle) !== readAppProfileMarker(userDataPath)) {
    return null
  }
  try {
    const checkFile = join(userDataPath, 'profile-runtime-check.txt')
    const options = { checkFile, userDataPath, unattended: true }
    if (refreshAppProfileBundle(bundle, defaultAppOf(bundle), runTool, options)) {
      process.stderr.write(`[serve] Updated the profile app ${bundle}.\n`)
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === KEYCHAIN_BLOCKED) {
      process.stderr.write(`[serve] ${error.message}\n`)
      // The supervisor waits and tries again, and does not count this exit as a crash.
      return SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
    }
    process.stderr.write(`[serve] ${errorMessage(error)} It starts with its old version.\n`)
  }
  return null
}
