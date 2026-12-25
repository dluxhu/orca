// Fork patch: the top-level Profiles menu (macOS). See docs/fork/profiles-design.md.
import { translateMain } from '../i18n/main-i18n'
import { formatKeybindingList } from '../../shared/keybindings/formatting'

export type AppMenuProfilesOption = {
  /** The items of the top-level Profiles menu (macOS). */
  getProfilesMenuItems?: (managerShortcut: string) => Electron.MenuItemConstructorOptions[]
}

/** The Profiles menu, or nothing; the manager's shortcut is a display hint, as in the View menu. */
export function appMenuProfiles(
  options: AppMenuProfilesOption,
  managerBindings: readonly string[]
): Electron.MenuItemConstructorOptions[] {
  const items = options.getProfilesMenuItems?.(formatKeybindingList(managerBindings, 'darwin'))
  return items ? [{ label: translateMain('menu.profiles', 'Profiles'), submenu: items }] : []
}
