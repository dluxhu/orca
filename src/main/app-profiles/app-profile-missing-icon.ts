// The icon of a profile made before profile icons: docs/fork/profiles-design.md, section 8.
import { destroySystemTray } from '../tray/system-tray'
import { mainProcessState as state } from '../startup/main-process-state'
import { applyAppIcon } from '../window/desktop-integration/app-icon'
import { getAppProfile } from './app-profile'
import { forgetOwnDockIcon, ownDockIcon } from './app-profile-dock-icon'
import { runCli } from './profile-manager-cli'

/**
 * In a profile app without a kept icon: the CLI makes the name badge of the profile in the
 * background (`set-icon --if-missing`). Then the Dock tile (for the `appIcon` setting) and the
 * menu-bar image show the new icon.
 */
export function makeMissingProfileIcon(appIcon: () => unknown): void {
  const profile = getAppProfile()
  if (!profile || ownDockIcon()) {
    return
  }
  void runCli(['profiles', 'set-icon', profile.id, '--if-missing', '--json']).then((reply) => {
    if (!reply.ok) {
      console.warn('[profiles] cannot make the profile icon:', reply.error.message)
      return
    }
    forgetOwnDockIcon()
    applyAppIcon(appIcon())
    // The menu bar reads the profile's template when it is made, so a shown one is made again.
    if (process.platform === 'darwin' && state.store?.getSettings().showMenuBarIcon !== false) {
      void destroySystemTray()
        .then(() => import('../startup/main-window/main-window-actions'))
        .then(({ syncMacMenuBarIcon }) => syncMacMenuBarIcon(true))
    }
  })
}
