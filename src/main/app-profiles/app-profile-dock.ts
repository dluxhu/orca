// A profile's serve keeps its Dock tile while it runs without a window. See
// docs/fork/profiles-design.md, section 4.
import { app, Menu, type BrowserWindow } from 'electron'
import { translateMain } from '../i18n/main-i18n'
import { quitProcess } from '../startup/quit/process-quit-request'

let profileServe = false

/** Set once at the start of a profile's serve (endsProfileStart). */
export function markProfileServe(): void {
  profileServe = true
}

/**
 * A profile's serve keeps its Dock tile and running dot with no window open (owner, phase 3), so
 * a click on the tile opens a window in it. Any other serve hides the tile then (#16061).
 */
export function keepsDockTileWithoutWindow(): boolean {
  return profileServe
}

/**
 * The Dock tile of a profile's serve, which starts windowless as an accessory app: the regular
 * policy brings the tile back without dock.show(), which would take the foreground. Its menu: Open
 * Window, and Stop (the serve stops; the settings stay).
 */
export function installProfileDockMenu(
  openWindow: () => void,
  getWindow: () => BrowserWindow | null,
  target: Pick<typeof app, 'setActivationPolicy'> & { dock?: Pick<Electron.Dock, 'setMenu'> } = app
): boolean {
  const dock = target.dock
  if (!profileServe || !dock) {
    return false
  }
  target.setActivationPolicy('regular')
  dock.setMenu(
    Menu.buildFromTemplate([
      {
        label: translateMain('menu.profileDockOpenWindow', 'Open Window'),
        click: () => {
          const window = getWindow()
          if (window && !window.isDestroyed()) {
            window.show()
            window.focus()
          } else {
            openWindow()
          }
        }
      },
      // The serve exits cleanly: its supervisor and a login job do not start it again.
      { label: translateMain('menu.profileDockStop', 'Stop'), click: () => quitProcess() }
    ])
  )
  return true
}
