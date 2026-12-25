// A profile's new icon in the macOS menu bar (fork patch). The menu bar reads the profile's template
// when it is made (mac-menu-bar-image.ts), so a shown one is made again.
import { destroySystemTray } from '../tray/system-tray'
import { mainProcessState as state } from '../startup/main-process-state'

export function refreshMacMenuBarImage(): void {
  if (process.platform !== 'darwin' || state.store?.getSettings().showMenuBarIcon === false) {
    return
  }
  void destroySystemTray()
    .then(() => import('../startup/main-window/main-window-tray-icon'))
    .then(({ syncMacMenuBarIcon }) => syncMacMenuBarIcon(true))
}
