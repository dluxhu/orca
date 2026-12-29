import type { BrowserWindow } from 'electron'
import { isProfileServe } from '../../app-profiles/app-profile-dock'
import { createSystemTray, setMacMenuBarIconVisible } from '../../tray/system-tray'
import { loadCachedRolloutConfig } from '../../updater/rollout/rollout-flags'
import { mainProcessState as state } from '../main-process-state'
import { getSystemTrayOptions } from './main-window-actions'

// Every caller waits for the saved rollout block so the launch's icon owner is decided once, correctly.
export function syncMacMenuBarIcon(showMenuBarIcon: boolean, onCreated?: () => void): void {
  void loadCachedRolloutConfig().then(() => {
    // Fork patch (app profiles): an app's own serve keeps the desktop app's menu bar icon (item 82).
    const options =
      process.platform === 'darwin' &&
      (!state.isServeMode || isProfileServe()) &&
      getSystemTrayOptions()
    if (options && !state.isQuitting) {
      setMacMenuBarIconVisible(showMenuBarIcon, { ...options, onCreated })
    }
  })
}

export function createSystemTrayDeferred(
  window: BrowserWindow,
  onCreated?: () => void
): () => void {
  let trayCreated = false
  return () => {
    if (trayCreated || window.isDestroyed() || state.isQuitting || !state.store) {
      return
    }
    trayCreated = true
    if (process.platform === 'darwin') {
      syncMacMenuBarIcon(state.store.getSettings().showMenuBarIcon !== false, onCreated)
      return
    }
    const options = getSystemTrayOptions()
    if (options && createSystemTray(options)) {
      onCreated?.()
    }
  }
}
