// Fork patch (app profiles): a terminal serve of a profile. See docs/fork/profiles-design.md, section 4.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  KEEP_RUNNING_FILE,
  readAppProfileMarker
} from '../../shared/app-profiles/app-profile-paths'
import { resolveLaunchUserDataPath } from '../runtime/profile/launch-user-data-path'
import {
  defaultServeServiceDeps,
  installServeService,
  type ServeServiceDeps
} from './serve-service'

/**
 * Fork patch (app profiles): a profile's serve started from a terminal (not under a service
 * manager, so not --supervise) also turns on "Restart service at login" (the LaunchAgent, written
 * without starting it, with the same flags) and "Keep running in the background" (owner,
 * 2026-12-02). The default app's serve changes nothing. A failure only warns: the serve starts.
 */
export async function rememberTerminalProfileServe(
  options: {
    port?: string | null
    bind?: string | null
    pairingAddress?: string | null
    allowPublic?: boolean
    refusePublic?: boolean
  },
  deps: ServeServiceDeps = defaultServeServiceDeps()
): Promise<void> {
  const userDataPath = resolveLaunchUserDataPath(deps.env)
  if (deps.platform !== 'darwin' || readAppProfileMarker(userDataPath) === null) {
    return
  }
  try {
    await installServeService({ ...options, command: null, dryRun: false, start: false }, deps)
    writeFileSync(join(userDataPath, KEEP_RUNNING_FILE), '')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.warn(`[profiles] This serve did not turn on Restart service at login: ${reason}`)
  }
}
