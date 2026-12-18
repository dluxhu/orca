// Fork patch: the top-level Profiles menu (macOS). See docs/fork/profiles-design.md.
import { translateMain } from '../i18n/main-i18n'

export type AppMenuProfilesOption = {
  /** The items of the top-level Profiles menu (macOS). */
  getProfilesMenuItems?: (managerShortcut: string) => Electron.MenuItemConstructorOptions[]
}

/** The Profiles menu, or nothing; `managerShortcut` is a display hint, as in the View menu. */
export function appMenuProfiles(
  options: AppMenuProfilesOption,
  managerShortcut: string
): Electron.MenuItemConstructorOptions[] {
  const items = options.getProfilesMenuItems?.(managerShortcut)
  return items ? [{ label: translateMain('menu.profiles', 'Profiles'), submenu: items }] : []
}
