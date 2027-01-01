// A profile always runs as its `orca serve`; the profile app only opens a window in it.
// See docs/fork/profiles-design.md, section 4.
import { runProcessSync, spawnProcess } from '@orca/process-host'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { app, dialog } from 'electron'
import { defaultAppOf } from '../../cli/app-profiles/app-profile-create'
import { associatedBundleIdsXml } from '../../shared/app-profiles/app-profile-login-items'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  SERVE_LAUNCHD_LABEL_PREFIX,
  serveProfileSuffix
} from '../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import type { SecondInstanceLaunchKind } from '../startup/profile-startup/single-instance-lock'
import { isBackgroundLaunch } from '../window/activation/foreground-activation-policy'
import type { AppProfile } from './app-profile'

/** The start that the open script makes: a serve should hold the profile by then. */
export const SERVE_STARTED_ARG = '--orca-profile-serve-started'

// Waits up to 30 s until a new serve has written the runtime file, then opens the app, whose start
// hands its window request to that serve. $0 bundle, $1 runtime file, $2 the pid in it before.
export const OPEN_WHEN_SERVING_SCRIPT = [
  'i=0',
  'while [ $i -lt 150 ]; do',
  '  p=$(grep -o \'"pid": *[0-9]*\' "$1" 2>/dev/null | head -1 | grep -o \'[0-9]*$\')',
  '  if [ -n "$p" ] && [ "$p" != "$2" ] && kill -0 "$p" 2>/dev/null; then break; fi',
  '  sleep 0.2; i=$((i+1))',
  'done',
  `exec /usr/bin/open -n "$0" --args ${SERVE_STARTED_ARG}`
].join('\n')

export type ProfileServeJob = {
  /** `gui/<uid>/<label>` */
  target: string
  /** The LaunchAgent: "Restart service at login" is on while it exists. */
  unitPath: string
  logPath: string
}

export function profileServeJob(userDataPath: string, home = homedir()): ProfileServeJob {
  const label = `${SERVE_LAUNCHD_LABEL_PREFIX}.${serveProfileSuffix(userDataPath)}`
  return {
    target: `gui/${process.getuid?.() ?? 0}/${label}`,
    unitPath: join(home, 'Library', 'LaunchAgents', `${label}.plist`),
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
 * Starts the profile's serve: its LaunchAgent job when the profile keeps running in the
 * background, else a supervised `orca serve` on the saved port, logged like the job.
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
  const job = deps.job ?? profileServeJob(profile.userDataPath)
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
    args: ['--profile', profile.id, 'serve', '--supervise', '--no-pairing'],
    env,
    detached: true,
    stdio: ['ignore', log, log]
  }).unref()
}

/**
 * A profile app start (not serve): the window opens in the profile's serve, which this start
 * starts when none runs. `restart`: the bundle changed, so a running serve job restarts from it.
 * The app process always exits here.
 */
export function openProfileInServe(
  profile: Pick<AppProfile, 'id' | 'userDataPath'>,
  restart: boolean,
  deps: { start?: typeof startProfileServe; launchctl?: typeof launchctl } = {}
): void {
  const bundle = resolve(dirname(process.execPath), '..', '..')
  const before = runtimePid(profile.userDataPath)
  const job = profileServeJob(profile.userDataPath)
  // The restarted job runs the new bundle while someone is at the screen for its one Keychain prompt.
  const restarted = restart && (deps.launchctl ?? launchctl)(['kickstart', '-k', job.target])
  if (!restarted) {
    // A serve that holds the profile gets this start's request and opens the window.
    // shortcut: a serve started by hand keeps an old bundle until it starts again; restart it then.
    const launchKind: SecondInstanceLaunchKind = isBackgroundLaunch() ? 'background' : 'user'
    if (!app.requestSingleInstanceLock({ launchKind })) {
      app.exit(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
      return
    }
    app.releaseSingleInstanceLock()
    if (process.argv.includes(SERVE_STARTED_ARG)) {
      // The serve this start started did not come up: say so once instead of starting it again.
      dialog.showErrorBox(
        `${profile.id}: the server did not start`,
        `Orca could not start this profile's server. Its log: ${job.logPath}`
      )
      app.exit(1)
      return
    }
    ;(deps.start ?? startProfileServe)(profile, bundle)
  }
  spawnProcess({
    program: '/bin/sh',
    args: [
      '-c',
      OPEN_WHEN_SERVING_SCRIPT,
      bundle,
      getRuntimeMetadataPath(profile.userDataPath),
      before
    ],
    detached: true,
    stdio: 'ignore'
  }).unref()
  app.exit(0)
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
