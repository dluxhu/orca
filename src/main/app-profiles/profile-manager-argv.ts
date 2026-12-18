// The Profile Manager's requests in a start's argv (fork patch), out of src/main/index.ts.
import { app } from 'electron'
import {
  PROFILE_MANAGER_ARG,
  QUIT_COMPLETELY_ARG
} from '../../shared/app-profiles/app-profile-paths'
import { openProfileManagerWindow } from './profile-manager-window'
import { quitAndStopAllSessionsFromUserCommand } from '../startup/main-window/main-window-actions'
import { checkForUpdateIfAsked } from './app-profile-update'

/** `orca profiles manager` asks for the Profile Manager window only. True when argv asks for it. */
export function openProfileManagerIfAsked(argv: readonly string[]): boolean {
  if (!argv.includes(PROFILE_MANAGER_ARG)) {
    return false
  }
  void app.whenReady().then(() => openProfileManagerWindow())
  return true
}

/** A second start's argv: the Profile Manager window, or the Profile Manager row's Quit Completely
 *  (this serve asks, then stops its sessions and itself). True when argv asks for one of them.
 *  A profile app's update check request also runs here; the start then activates as usual. */
export function handleProfileManagerRequest(argv: readonly string[]): boolean {
  checkForUpdateIfAsked(argv)
  if (openProfileManagerIfAsked(argv)) {
    return true
  }
  if (!argv.includes(QUIT_COMPLETELY_ARG)) {
    return false
  }
  void app.whenReady().then(() => quitAndStopAllSessionsFromUserCommand())
  return true
}
