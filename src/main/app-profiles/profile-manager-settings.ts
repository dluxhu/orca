// Settings of this app's own profile: Restart service at login, Keep running in the background,
// Open app at login and the saved port.
// See docs/fork/profiles-design.md, section 4.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { OPEN_AT_LOGIN_FILE } from '../../shared/app-profiles/app-profile-paths'
import {
  DEFAULT_APP_PORT,
  type AppProfileChange,
  type AppProfileReply,
  type AppProfilesState,
  type OwnAppProfile
} from '../../shared/app-profiles/app-profile-rules'
import { isTrustedUIRenderer } from '../ipc/ui'
import { isProfileManagerRenderer } from './profile-manager-window'

/** This app's own profile, as Settings shows it. */
export function ownAppProfile({ rows, currentId }: AppProfilesState): OwnAppProfile {
  // The Profile Manager app has no Settings, so a null id does not come here.
  const id = currentId ?? 'default'
  const own = rows.find((row) => row.id === id)
  if (!own) {
    throw new Error(`No profile "${id}".`)
  }
  return {
    id: own.id,
    enabled: own.startAtLogin,
    keepRunning: own.id === 'default' ? null : own.keepRunning === true,
    openAtLogin: own.openAtLogin === true,
    port: own.port,
    // appProfilePortError checks the default app's range itself.
    otherPorts: rows
      .filter((row) => row.id !== own.id && row.id !== 'default')
      .map((row) => row.port),
    defaultPort: rows.find((row) => row.id === 'default')?.port ?? DEFAULT_APP_PORT,
    serverRuns: own.state === 'background'
  }
}

/**
 * "Open app at login" is this app's own macOS login item (the Dock's Options > Open at Login); macOS
 * lets an app set only its own. The Profile Manager reads the copy that this writes in userData.
 */
async function syncOpenAtLogin(userDataPath: string): Promise<boolean> {
  const enabled = app.getLoginItemSettings().openAtLogin
  const copy = join(userDataPath, OPEN_AT_LOGIN_FILE)
  await (enabled ? writeFile(copy, '') : rm(copy, { force: true }))
  return enabled
}

/** Settings in the main window changes only this app's own profile. */
export function registerOwnProfileIpc(
  readState: () => Promise<AppProfilesState>,
  change: (change: AppProfileChange) => Promise<AppProfileReply>
): void {
  const fromSettings =
    <T extends unknown[], R>(handler: (...args: T) => Promise<R>) =>
    (event: IpcMainInvokeEvent, ...args: T): Promise<R> =>
      isTrustedUIRenderer(event.sender) || isProfileManagerRenderer(event.sender)
        ? handler(...args)
        : Promise.reject(new Error('Only an Orca window can do this.'))
  const ownId = async (): Promise<string> => ownAppProfile(await readState()).id
  // A change in the Dock shows in the Profile Manager after this app's next start.
  void app
    .whenReady()
    .then(() => syncOpenAtLogin(app.getPath('userData')))
    .catch((error: unknown) => console.warn('[profiles] Open app at login copy:', error))
  ipcMain.handle(
    'appProfiles:ownProfile',
    fromSettings(async () => ({
      ...ownAppProfile(await readState()),
      openAtLogin: await syncOpenAtLogin(app.getPath('userData'))
    }))
  )
  ipcMain.handle(
    'appProfiles:setOwnOpenAtLogin',
    fromSettings(async (enabled: unknown): Promise<AppProfileReply> => {
      app.setLoginItemSettings({ openAtLogin: enabled === true })
      return { ok: true, result: { openAtLogin: await syncOpenAtLogin(app.getPath('userData')) } }
    })
  )
  ipcMain.handle(
    'appProfiles:setOwnStartAtLogin',
    fromSettings(async (enabled: unknown) =>
      change({ kind: 'start-at-login', id: await ownId(), enabled: enabled === true })
    )
  )
  ipcMain.handle(
    'appProfiles:setOwnKeepRunning',
    fromSettings(async (enabled: unknown) =>
      change({ kind: 'keep-running', id: await ownId(), enabled: enabled === true })
    )
  )
  // The CLI checks the port: its range, and the ports of the other profiles.
  ipcMain.handle(
    'appProfiles:setOwnPort',
    fromSettings(async (port: unknown) =>
      change({ kind: 'set-port', id: await ownId(), port: Number(port) })
    )
  )
}
