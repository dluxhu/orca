// Quit of a profile's serve. See docs/fork/profiles-design.md, section 4.
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { APP_PROFILE_MARKER, KEEP_RUNNING_FILE } from '../../shared/app-profiles/app-profile-paths'
import { quitProcess } from '../startup/quit/process-quit-request'
import type { AppMenuQuitHandlers } from '../menu/app-menu-quit-item'

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/**
 * A user Quit of a serve closes its windows and the serve keeps running (#15537). A profile's serve
 * (its userData has the profile marker) keeps running only while "Keep running in the background"
 * is on; else its Quit stops it.
 */
export function profileAwareQuit(
  closeWindows: () => void,
  deps: { userDataPath?: () => string; stop?: () => void } = {}
): () => Promise<void> {
  return async () => {
    const userData = deps.userDataPath?.() ?? app.getPath('userData')
    const stops =
      (await exists(join(userData, APP_PROFILE_MARKER))) &&
      !(await exists(join(userData, KEEP_RUNNING_FILE)))
    if (stops) {
      ;(deps.stop ?? quitProcess)()
      return
    }
    closeWindows()
  }
}

/** The app menu's Quit handlers, whose onQuit (serve mode only) follows profileAwareQuit. */
export function withProfileAwareQuit(handlers: AppMenuQuitHandlers): AppMenuQuitHandlers {
  if (!handlers.onQuit) {
    return handlers
  }
  const quit = profileAwareQuit(handlers.onQuit)
  return { ...handlers, onQuit: () => void quit() }
}

/** In userData: the one-time migration below ran. */
export const KEEP_RUNNING_MIGRATED_FILE = 'keep-running-migrated'

/**
 * Once per profile (owner, 2026-12-02): a profile that already has its login job from an earlier
 * build also keeps running in the background, so its server does not stop at the next Quit.
 */
export async function migrateKeepRunning(userDataPath: string, unitPath: string): Promise<void> {
  const marker = join(userDataPath, KEEP_RUNNING_MIGRATED_FILE)
  if (await exists(marker)) {
    return
  }
  if (await exists(unitPath)) {
    await writeFile(join(userDataPath, KEEP_RUNNING_FILE), '')
  }
  await writeFile(marker, '')
}
