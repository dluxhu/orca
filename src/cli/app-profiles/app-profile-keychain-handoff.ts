// The Keychain key of a profile app moves to its new build after a refresh, without a prompt:
// docs/fork/profiles-design.md, section 7, "The Keychain handoff".
import { runProcessSync } from '@orca/process-host'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  APP_PROFILE_PLIST_ID_KEY,
  readPlistString
} from '../../shared/app-profiles/app-profile-paths'
import { RuntimeClientError } from '../runtime/connection/types'

const HANDOFF_ADDON = 'orca_keychain_handoff.node'
/** In the profile's userData from before the swap until the key is the new build's. */
const HANDOFF_PENDING = 'profile-keychain-handoff'
const LOCK_FILE = 'profile-keychain.lock'
// open(2) on macOS: the kernel drops such a lock when its process ends, so it is never stale.
const O_NONBLOCK = 0x4
const O_SHLOCK = 0x10
const O_EXLOCK = 0x20
const O_CREAT = 0x200
const LOCK_WAIT_MS = 15_000
/** The new build waits up to 15 s for the previous one. */
const TAKE_TIMEOUT_MS = 40_000

export const KEYCHAIN_BLOCKED = 'profile_keychain_blocked'

/** What `take` of keychain-handoff.c returns; it says there what each one means. */
export type HandoffOutcome = 'done' | 'none' | 'refused' | 'unanswered' | 'later' | 'blocked'
/** `previous`: the bundle that this build replaced, when it is still there. `lock`: the open lock. */
export type TakeKey = (
  bundle: string,
  previous: string | null,
  addon: string,
  lock: number
) => HandoffOutcome

/** The Keychain item of a profile: Electron names it after app.setName('orca-<id>'). */
export const keychainServiceOf = (id: string): string => `orca-${id} Safe Storage`
/** Holds the key while a handoff makes the real item again (keychain-handoff.c). */
export const temporaryKeychainServiceOf = (id: string): string =>
  `${keychainServiceOf(id)} (update)`

/**
 * Opens the profile's lock: `shared` for a serve until it has read its key, alone for a refresh with
 * its handoff. So no serve looks for the item while a handoff makes it again. Null after 15 s.
 */
export function lockProfileKeychain(
  userDataPath: string,
  shared: boolean,
  waitMs = LOCK_WAIT_MS
): number | null {
  const flags = O_CREAT | O_NONBLOCK | (shared ? O_SHLOCK : O_EXLOCK)
  for (const end = Date.now() + waitMs; ;) {
    try {
      return openSync(join(userDataPath, LOCK_FILE), flags, 0o600)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EAGAIN')) {
        throw error
      }
    }
    if (Date.now() >= end) {
      return null
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
}

const pendingFile = (userDataPath: string): string => join(userDataPath, HANDOFF_PENDING)

export const isHandoffPending = (userDataPath: string): boolean =>
  existsSync(pendingFile(userDataPath))

/** Before the swap: a start after a crash finishes the handoff. */
export function announceHandoff(defaultApp: string, userDataPath: string): void {
  // An older Orca has no addon.
  if (!existsSync(join(defaultApp, 'Contents', 'Resources', HANDOFF_ADDON))) {
    return
  }
  const fd = openSync(pendingFile(userDataPath), 'w', 0o600)
  fsyncSync(fd)
  closeSync(fd)
}

/** The exit code of `security`: 0 found, 44 not found. Without -w or -g it reads no secret, so macOS never asks. */
const findItem = (service: string): number | null =>
  runProcessSync({ program: '/usr/bin/security', args: ['find-generic-password', '-s', service] })
    .code

const TAKE_SCRIPT =
  'process.stdout.write(require(process.argv[1]).take(process.argv[2], process.argv[1]))'

const OUTCOMES: readonly HandoffOutcome[] = [
  'done',
  'none',
  'refused',
  'unanswered',
  'later',
  'blocked'
]

/** Runs `take` of the addon in the profile app's new build. The key never enters this process. */
export const takeKey: TakeKey = (bundle, previous, addon, lock) => {
  const plistOf = (app: string): string => readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')
  const executableOf = (app: string): string =>
    join(app, 'Contents', 'MacOS', readPlistString(plistOf(app), 'CFBundleExecutable') ?? '')
  const id = readPlistString(plistOf(bundle), APP_PROFILE_PLIST_ID_KEY) ?? ''
  const run = (): ReturnType<typeof runProcessSync> =>
    runProcessSync({
      program: executableOf(bundle),
      // The addon compares it with its own path, which has no links.
      args: [
        '-e',
        TAKE_SCRIPT,
        addon,
        previous === null ? '' : realpathSync(executableOf(previous))
      ],
      // With its own copy of the lock it stays alone when this process is killed.
      stdio: ['ignore', 'pipe', 'pipe', lock],
      env: {
        HOME: process.env.HOME ?? homedir(),
        PATH: '/usr/bin:/bin',
        ELECTRON_RUN_AS_NODE: '1'
      },
      timeoutMs: TAKE_TIMEOUT_MS
    })
  // A crashed one starts once more: it goes on where the first one stopped.
  for (let attempt = 0; attempt < 2 && existsSync(addon); attempt++) {
    let result: ReturnType<typeof runProcessSync>
    try {
      result = run()
    } catch (error) {
      console.warn(`[profiles] Keychain handoff of ${id} did not start:`, error)
      break
    }
    const [word, status] = result.stdout.split(' ')
    const outcome = OUTCOMES.find((known) => known === word)
    if (outcome) {
      if (outcome === 'refused' || outcome === 'unanswered' || status !== '0') {
        console.warn(`[profiles] Keychain handoff of ${id}: ${outcome}, status ${status}`)
      }
      return outcome
    }
    console.warn(`[profiles] Keychain handoff of ${id} ended with ${result.signal ?? result.code}`)
    if (result.timedOut) {
      break
    }
  }
  // It stopped at an unknown step: a start is safe with the real item, or without a temporary one.
  return findItem(keychainServiceOf(id)) === 0 || findItem(temporaryKeychainServiceOf(id)) === 44
    ? 'later'
    : 'blocked'
}

/**
 * Finishes a pending handoff; the caller holds `lock`. After "later" and "unanswered" it stays
 * pending, and the previous bundle must stay too. Throws when the profile must not start: Electron would make a new
 * key, which opens none of the saved logins.
 */
export function settleHandoff(
  bundle: string,
  previous: string | null,
  defaultApp: string,
  userDataPath: string,
  lock: number,
  take: TakeKey = takeKey
): HandoffOutcome {
  if (!isHandoffPending(userDataPath)) {
    return 'done'
  }
  const addon = join(defaultApp, 'Contents', 'Resources', HANDOFF_ADDON)
  const outcome = take(bundle, previous, addon, lock)
  if (outcome === 'blocked') {
    throw new RuntimeClientError(
      KEYCHAIN_BLOCKED,
      'Orca cannot open the saved logins of this profile now, so it did not start. Nothing is lost. ' +
        'Unlock your login keychain in Keychain Access, then open this app again.'
    )
  }
  if (outcome !== 'later' && outcome !== 'unanswered') {
    rmSync(pendingFile(userDataPath), { force: true })
  }
  return outcome
}

/** The real Keychain item is still the previous build's. */
export const stillPrevious = (outcome: HandoffOutcome): boolean =>
  outcome === 'refused' || outcome === 'unanswered'

/** Puts the previous build back in the place of the new one. */
export function restorePrevious(appPath: string, previous: string, stagingPrefix: string): void {
  const staging = mkdtempSync(join(dirname(appPath), stagingPrefix))
  const next = join(staging, basename(appPath))
  renameSync(appPath, next)
  try {
    renameSync(previous, appPath)
  } catch (error) {
    renameSync(next, appPath)
    throw error
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
