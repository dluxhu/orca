// A profile always runs as its `orca serve`; the profile app only opens a window in it. The
// default app does the same on macOS (dlux, item 82). See docs/fork/profiles-design.md, section 4.
import { runProcessSync, spawnProcess } from '@orca/process-host'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  statSync
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { app, dialog } from 'electron'
import { defaultAppOf } from '../../cli/app-profiles/app-profile-create'
import { associatedBundleIdsXml } from '../../shared/app-profiles/app-profile-login-items'
import { savedServeFlags } from '../../shared/app-profiles/app-profile-paths'
import { serveServiceArgs } from '../../cli/runtime/serve/supervision/serve-service-unit'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { serveServiceUnitOf } from '../../cli/app-profiles/app-profile-list'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import type { SecondInstanceLaunchKind } from '../startup/profile-startup/single-instance-lock'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import type { AppProfile } from './app-profile'

/** The start that the open script makes: a serve should hold the profile by then. */
export const SERVE_STARTED_ARG = '--orca-profile-serve-started'
/** On the default app's serve that an app start started: it is the app's own serve. */
export const APP_STARTED_SERVE_ENV = 'ORCA_APP_STARTED_SERVE'
/** The default app in the shape of a profile: id `default`, and the default app's userData. */
export const DEFAULT_APP_ID = 'default'

// Waits until a new serve has written the runtime file, then opens the app, whose start hands its
// window request to that serve. $0 bundle, $1 runtime file, $2 the pid in it before, $3 a process
// to wait for: when it ends, the app starts as if it was just opened. $4 empty: wait at most 30 s.
// Then the arguments for that start.
export const OPEN_WHEN_SERVING_SCRIPT = [
  `i=0; started=${SERVE_STARTED_ARG}`,
  'while [ $i -lt 150 ] || [ -n "$4" ]; do',
  '  p=$(grep -o \'"pid": *[0-9]*\' "$1" 2>/dev/null | head -1 | grep -o \'[0-9]*$\')',
  '  if [ -n "$p" ] && [ "$p" != "$2" ] && kill -0 "$p" 2>/dev/null; then break; fi',
  '  if [ -n "$3" ] && ! kill -0 "$3" 2>/dev/null; then started=; break; fi',
  '  sleep 0.2; i=$((i+1))',
  'done',
  'shift 4',
  'exec /usr/bin/open -n "$0" --args $started "$@"'
].join('\n')

export type ProfileServeJob = {
  /** `gui/<uid>/<label>` */
  target: string
  /** The LaunchAgent: "Restart service at login" is on while it exists. */
  unitPath: string
  logPath: string
}

export function profileServeJob(
  userDataPath: string,
  home = homedir(),
  isDefault = false
): ProfileServeJob {
  const { label, unitPath } = serveServiceUnitOf(userDataPath, isDefault, home)
  return {
    target: `gui/${process.getuid?.() ?? 0}/${label}`,
    unitPath,
    logPath: join(home, 'Library', 'Logs', 'Orca', `${label}.log`)
  }
}

// shortcut: synchronous launchctl before ready, where nothing can await; slice 5 moves the start to an async step.
function launchctl(args: string[]): boolean {
  return runProcessSync({ program: '/bin/launchctl', args }).code === 0
}

function runtimePid(userDataPath: string): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(getRuntimeMetadataPath(userDataPath), 'utf8'))
    const pid = typeof raw === 'object' && raw !== null && 'pid' in raw ? raw.pid : null
    return typeof pid === 'number' ? String(pid) : ''
  } catch {
    return ''
  }
}

/**
 * The serve that holds this userData but does not answer yet: it starts, or macOS asks it for the
 * Keychain password. '' when there is none. A lock request would hang on it, and Chromium then
 * kills it after 20 seconds.
 */
export function waitingServePid(userDataPath: string): string {
  try {
    // Chromium's lock: a link to `<host>-<pid>`.
    const lock = join(userDataPath, 'SingletonLock')
    const pid = /-(\d+)$/.exec(readlinkSync(lock))?.[1] ?? ''
    const { stdout } = runProcessSync({ program: '/bin/ps', args: ['-o', 'comm=', '-p', pid] })
    // The full path: every profile has the same executable name, and a pid is used again.
    if (pid === '' || stdout.trim() !== process.execPath) {
      return ''
    }
    // A runtime file that is newer than the lock is from this process, or from its backend.
    const runtime = getRuntimeMetadataPath(userDataPath)
    const answers = existsSync(runtime) && statSync(runtime).mtimeMs >= lstatSync(lock).mtimeMs
    return answers ? '' : pid
  } catch {
    return ''
  }
}

/**
 * Starts the profile's serve: its LaunchAgent job ("Restart service at login"), else a supervised
 * `orca serve` on the saved port with the saved serve settings, logged like the job. The default app's serve that this starts is
 * marked as the app's own (APP_STARTED_SERVE_ENV).
 */
export function startProfileServe(
  profile: Pick<AppProfile, 'id' | 'userDataPath'>,
  bundle: string,
  deps: {
    job?: ProfileServeJob
    launchctl?: typeof launchctl
    spawn?: (spec: Parameters<typeof spawnProcess>[0]) => { unref: () => void }
  } = {}
): void {
  const isDefault = profile.id === DEFAULT_APP_ID
  const job = deps.job ?? profileServeJob(profile.userDataPath, homedir(), isDefault)
  const run = deps.launchctl ?? launchctl
  // A loaded job starts with kickstart; a job that Stop booted out loads again.
  if (
    existsSync(job.unitPath) &&
    (run(['kickstart', job.target]) || run(['bootstrap', dirname(job.target), job.unitPath]))
  ) {
    return
  }
  mkdirSync(dirname(job.logPath), { recursive: true })
  const log = openSync(job.logPath, 'a')
  const orca = join(defaultAppOf(bundle), 'Contents', 'Resources', 'bin', 'orca')
  // The launcher hands over to a session's CLI when these name one; this start has none.
  const { ORCA_CLI_COMMAND: _command, ORCA_CLI_HANDOFF: _handoff, ...env } = process.env
  ;(deps.spawn ?? spawnProcess)({
    program: orca,
    // The job's flags without --port: serve takes the saved port.
    args: [
      ...(isDefault ? [] : ['--profile', profile.id]),
      ...serveServiceArgs(savedServeFlags(profile.userDataPath))
    ],
    env: isDefault ? { ...env, [APP_STARTED_SERVE_ENV]: '1' } : env,
    detached: true,
    stdio: ['ignore', log, log]
  }).unref()
}

// What this start was asked to open, for the start that the serve gets: its own arguments, and an
// orca: link or Open With file, which macOS hands over only after will-finish-launching.
function forwardedArgs(opened: readonly string[]): string[] {
  const own = process.argv
    .slice(1)
    .filter((arg) => arg !== SERVE_STARTED_ARG && !arg.startsWith('-psn_'))
  return [...own, ...opened]
}

/**
 * Waits for ready, so that macOS has handed over the links and files, then runs `finish`. A start
 * that lost the single-instance lock never gets ready, so it waits `lockLostWaitMs` instead.
 */
function handOver(finish: (opened: string[]) => void, lockLostWaitMs?: number): void {
  const opened: string[] = []
  app.on('open-url', (event, url) => {
    event.preventDefault()
    opened.push(url)
  })
  app.on('open-file', (event, path) => {
    event.preventDefault()
    opened.push(path)
  })
  if (lockLostWaitMs !== undefined) {
    setTimeout(() => finish(opened), lockLostWaitMs)
    return
  }
  void app.whenReady().then(() => setImmediate(() => finish(opened)))
}

/** How long a start that lost the lock waits for macOS to hand over a link or file. */
export const LOCK_LOST_HANDOVER_MS = 1000

/**
 * A profile app start (not serve), or a default app start on macOS: the window opens in the serve,
 * which this start starts when none runs. `restart`: the bundle changed, so a running serve job
 * restarts from it. True when this start ends here: it exits once it has handed over. False only
 * for the default app whose started serve did not come up: it then runs as the desktop app.
 */
export function openProfileInServe(
  profile: Pick<AppProfile, 'id' | 'userDataPath'>,
  restart: boolean,
  deps: { start?: typeof startProfileServe; launchctl?: typeof launchctl } = {}
): boolean {
  const bundle = resolve(dirname(process.execPath), '..', '..')
  const before = runtimePid(profile.userDataPath)
  const isDefault = profile.id === DEFAULT_APP_ID
  const job = profileServeJob(profile.userDataPath, homedir(), isDefault)
  // The restarted job runs the new bundle while someone is at the screen for its one Keychain prompt.
  const restarted = restart && (deps.launchctl ?? launchctl)(['kickstart', '-k', job.target])
  const waiting = restarted ? '' : waitingServePid(profile.userDataPath)
  // The 30 s of the first wait are over: say what holds the window, and wait as long as it takes.
  const waitsLong = waiting !== '' && process.argv.includes(SERVE_STARTED_ARG)
  if (!restarted && waiting === '') {
    // A serve that holds the profile gets this start's request and opens the window.
    // shortcut: a serve started by hand keeps an old bundle until it starts again; restart it then.
    const launchKind: SecondInstanceLaunchKind = isBackgroundLaunch() ? 'background' : 'user'
    if (!app.requestSingleInstanceLock({ launchKind })) {
      // A link or file that came after the request goes to the serve in a start of its own.
      handOver((opened) => {
        if (opened.length > 0) {
          spawnProcess({
            program: '/usr/bin/open',
            args: ['-n', bundle, '--args', ...opened],
            detached: true,
            stdio: 'ignore'
          }).unref()
        }
        app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
      }, LOCK_LOST_HANDOVER_MS)
      return true
    }
    app.releaseSingleInstanceLock()
    if (process.argv.includes(SERVE_STARTED_ARG)) {
      if (isDefault) {
        // Today's desktop app, rather than no Orca at all.
        console.warn(`[profiles] the default app's server did not start; its log: ${job.logPath}`)
        return false
      }
      // The serve this start started did not come up: say so once instead of starting it again.
      dialog.showErrorBox(
        `${profile.id}: the server did not start`,
        `Orca could not start this profile's server. Its log: ${job.logPath}`
      )
      app.exit(1)
      return true
    }
    ;(deps.start ?? startProfileServe)(profile, bundle)
  }
  handOver((opened) => {
    spawnProcess({
      program: '/bin/sh',
      args: [
        '-c',
        OPEN_WHEN_SERVING_SCRIPT,
        bundle,
        getRuntimeMetadataPath(profile.userDataPath),
        before,
        waiting,
        waitsLong ? 'long' : '',
        ...forwardedArgs(opened)
      ],
      detached: true,
      stdio: 'ignore'
    }).unref()
    if (waitsLong) {
      dialog.showMessageBoxSync({
        type: 'info',
        message: `${isDefault ? 'Orca' : profile.id}: the server is still starting`,
        detail:
          'macOS may be asking for your Keychain password. Answer that question. ' +
          'The window then opens by itself.'
      })
    }
    app.exit(0)
  })
  return true
}

/**
 * Once, for a job written by an earlier build: Login Items lists the profile's serve job under the
 * profile app (AssociatedBundleIdentifiers). launchd reads the file again at the next login.
 */
export async function addJobAttribution(unitPath: string, bundleId: string): Promise<void> {
  const unit = await readFile(unitPath, 'utf8').catch(() => null)
  if (unit === null || unit.includes('<key>AssociatedBundleIdentifiers</key>')) {
    return
  }
  const label = /( {2}<key>Label<\/key>\n {2}<string>[^<]*<\/string>\n)/.exec(unit)
  if (label) {
    await writeFile(unitPath, unit.replace(label[1], label[1] + associatedBundleIdsXml([bundleId])))
  }
}
