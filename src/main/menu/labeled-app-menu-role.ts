import { withForkName } from '../../shared/fork-identity'
import { translateMain } from '../i18n/main-i18n'

export function labeledAppMenuRole(
  role: Electron.MenuItemConstructorOptions['role'],
  key: string,
  fallback: string
): Electron.MenuItemConstructorOptions {
  return { role, label: translateMain(key, fallback) }
}

// Fork patch: About and Hide name the fork. See docs/fork/PATCHES.md.
export function forkNamedAppMenuRole(
  role: Electron.MenuItemConstructorOptions['role'],
  key: string,
  fallback: string
): Electron.MenuItemConstructorOptions {
  return { role, label: withForkName(translateMain(key, fallback)) }
}
