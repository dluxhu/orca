// A profile app after an Orca update: docs/fork/profiles-design.md, section 7.
import { closeSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { app, dialog } from 'electron'
import {
  refreshAppProfileBundle,
  settleProfileHandoff
} from '../../cli/app-profiles/app-profile-bundle-refresh'
import { defaultAppOf, runTool } from '../../cli/app-profiles/app-profile-create'
import {
  isHandoffPending,
  KEYCHAIN_BLOCKED,
  lockProfileKeychain
} from '../../cli/app-profiles/app-profile-keychain-handoff'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import { errorMessage } from '../../shared/errors/error-message'
import { withholdUnreachableKeychainForServe } from '../host/serve-keychain-guard'
import { guardedSafeStorage } from '../host/safe-storage-availability'

const ownBundle = (): string => resolve(dirname(process.execPath), '..', '..')

/** A refresh copies the whole runtime, which a slow disk can stretch. */
const SERVE_LOCK_WAIT_MS = 60_000

/**
 * A profile's serve, before ready: finishes a pending Keychain handoff, then keeps every refresh
 * out until this process has read its key. Throws when the profile must not start now.
 */
function holdProfileKeychain(userDataPath: string): void {
  const lock = (shared: boolean): number => {
    const fd = lockProfileKeychain(userDataPath, shared, SERVE_LOCK_WAIT_MS)
    if (fd === null) {
      throw new Error('Another start of this profile still updates its app.')
    }
    return fd
  }
  if (isHandoffPending(userDataPath)) {
    const alone = lock(false)
    try {
      const bundle = ownBundle()
      settleProfileHandoff(bundle, defaultAppOf(bundle), userDataPath, alone)
    } finally {
      closeSync(alone)
    }
  }
  let shared: number
  try {
    shared = lock(true)
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      // No lock on this disk, and nothing is pending: the server starts as it did without one.
      console.warn('[profile] The Keychain lock does not open:', error)
      return
    }
    throw error
  }
  // This process may be the previous build, which the new build's Keychain item does not trust.
  const swappedAt = statSync(ownBundle()).ctimeMs
  if (swappedAt > (process.getCreationTime() ?? Infinity) && swappedAt <= Date.now()) {
    closeSync(shared)
    throw new Error('The profile app was updated during this start.')
  }
  void app
    .whenReady()
    .then(async () => {
      // As the ready handler does before its first read: no headless server waits at a prompt.
      await withholdUnreachableKeychainForServe({
        usesMockKeychain: app.commandLine.hasSwitch('use-mock-keychain'),
        warn: () => {}
      })
      // The first use reads the key; Electron then keeps it for the life of the process.
      guardedSafeStorage.isEncryptionAvailable()
      await guardedSafeStorage.isAsyncEncryptionAvailable()
    })
    .catch((error: unknown) => console.warn('[profile] Keychain:', error))
    .finally(() => closeSync(shared))
}

/**
 * A serve start changes no bundle: this process runs from it. `orca serve` refreshes the profile
 * app before it starts this process (app-profile-serve-refresh.ts), so a refresh that is still due
 * here failed or waits; serve only logs it. True: a refresh is due.
 */
export function noteOutdatedServingProfileApp(
  userDataPath: string,
  deps: { refresh?: typeof refreshAppProfileBundle; log?: (line: string) => void } = {}
): boolean {
  const refresh = deps.refresh ?? refreshAppProfileBundle
  const log = deps.log ?? console.warn
  const bundle = ownBundle()
  const checkFile = join(userDataPath, 'profile-runtime-check.txt')
  try {
    const options = { checkFile, userDataPath, checkOnly: true }
    if (!refresh(bundle, defaultAppOf(bundle), runTool, options)) {
      return false
    }
  } catch (error) {
    const reason = errorMessage(error)
    log(`[profile] Could not check the profile app ${bundle}: ${reason}`)
    return false
  }
  log(
    `[profile] The profile app ${bundle} runs an older Orca runtime; this server keeps it. ` +
      'To update it, open the profile app once (from Finder or the Dock): it updates itself ' +
      'and restarts its serve service from the updated app.'
  )
  return true
}

const isKeychainBlocked = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === KEYCHAIN_BLOCKED

/**
 * The refresh and the Keychain handoff of a profile start. True: the bundle changed. Null: the
 * profile must not start now, as Electron would make a new key that opens no saved login.
 */
export function prepareProfileApp(userDataPath: string, serve: boolean): boolean | null {
  try {
    const refreshed = refreshOutdatedProfileApp(userDataPath, serve)
    if (serve) {
      holdProfileKeychain(userDataPath)
    }
    return refreshed
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (serve) {
      // No dialog: it would hold a headless server. The supervisor waits and tries again, and does
      // not count this exit as a crash.
      console.error(`[profile] The server does not start: ${reason}`)
      app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
    } else {
      dialog.showErrorBox('Orca could not open this profile', reason)
      app.exit(1)
    }
    return null
  }
}

/**
 * Runs before the profile's locks. The profile app runs its own copy of the Electron runtime, and
 * the default app's app.asar. When the default app's runtime parts change (templateKeyOf), the app
 * copies the new runtime into its bundle. True: it did; the start then restarts the profile's serve
 * job from the new bundle (openProfileInServe). `serve`: only noteOutdatedServingProfileApp runs.
 */
export function refreshOutdatedProfileApp(
  userDataPath: string,
  serve = false,
  deps: { refresh?: typeof refreshAppProfileBundle } = {}
): boolean {
  if (serve) {
    noteOutdatedServingProfileApp(userDataPath, { refresh: deps.refresh })
    return false
  }
  const refresh = deps.refresh ?? refreshAppProfileBundle
  const bundle = ownBundle()
  const checkFile = join(userDataPath, 'profile-runtime-check.txt')
  try {
    if (!refresh(bundle, defaultAppOf(bundle), runTool, { checkFile, userDataPath })) {
      return false
    }
  } catch (error) {
    if (isKeychainBlocked(error)) {
      throw error
    }
    // The bundle is as it was: the app starts with its old runtime.
    dialog.showErrorBox(
      'Orca could not update this profile app',
      `${errorMessage(error)}\n\nIt starts with its old version.`
    )
    return false
  }
  return true
}
