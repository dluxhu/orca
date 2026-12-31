// The Profile Manager's changes of a profile's serve: Quit Completely (kind `stop`) and Start in
// background. See docs/fork/profiles-design.md, section 4.
import { runProcess } from '@orca/process-host'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { APP_SERVE_FILE, QUIT_COMPLETELY_ARG } from '../../shared/app-profiles/app-profile-paths'
import type {
  AppProfileChange,
  AppProfileReply,
  AppProfileRow
} from '../../shared/app-profiles/app-profile-rules'
import { errorMessage } from '../../shared/errors/error-message'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { readPidFile } from '../../cli/app-profiles/app-profile-list'
import {
  runServeServiceManager,
  type ServeServiceRun
} from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import { DEFAULT_APP_ID, profileServeJob, startProfileServe } from './app-profile-serve-start'

type ServeChange = Extract<AppProfileChange, { kind: 'stop' | 'start' }>

/** The pid that the profile's runtime file names, else NaN. */
export async function runtimePid(userDataPath: string): Promise<number> {
  try {
    const runtime: unknown = JSON.parse(
      await readFile(getRuntimeMetadataPath(userDataPath), 'utf8')
    )
    return typeof runtime === 'object' && runtime !== null && 'pid' in runtime
      ? Number(runtime.pid)
      : Number.NaN
  } catch {
    return Number.NaN
  }
}

/** A new start of the app, whose request its serve gets (second-instance): Quit Completely... */
async function askQuitCompletely(appPath: string): Promise<void> {
  const { code, stderr } = await runProcess({
    program: '/usr/bin/open',
    args: ['-n', '-a', appPath, '--args', QUIT_COMPLETELY_ARG]
  })
  if (code !== 0) {
    throw new Error(stderr.trim() || `open exited with ${code}`)
  }
}

/** Starts the profile's login job, when it has one, without blocking this app while launchctl runs. */
async function startServeJob(row: AppProfileRow, run: ServeServiceRun): Promise<boolean> {
  const isDefault = row.id === DEFAULT_APP_ID
  const { target, unitPath } = profileServeJob(row.userDataPath, homedir(), isDefault)
  try {
    await access(unitPath)
  } catch {
    return false
  }
  const launchctl = async (...args: string[]) => (await run('/bin/launchctl', args)).code === 0
  // A job that Quit Completely booted out loads again.
  return (
    (await launchctl('kickstart', target)) ||
    (await launchctl('bootstrap', dirname(target), unitPath))
  )
}

/**
 * Quit Completely (`stop`): the app's serve runs its own Quit Completely... (owner, 2026-12-05):
 * it asks, stops every terminal session, then stops itself through its supervisor, so a login job
 * does not restart it; the settings stay. The Kill all of the sessions runs in that serve's window,
 * so it is that serve's request, not a signal from here. Start: as an app start does, without a
 * window. The default app only for its own serve: Orca leaves another launch agent's serve alone.
 */
export async function changeProfileServe(
  change: ServeChange,
  rows: readonly AppProfileRow[],
  deps: {
    start?: typeof startProfileServe
    quitCompletely?: typeof askQuitCompletely
    run?: ServeServiceRun
  } = {}
): Promise<AppProfileReply> {
  const row = rows.find((candidate) => candidate.id === change.id)
  if (!row) {
    return { ok: false, error: { message: `No profile "${change.id}".` } }
  }
  if (change.kind === 'start') {
    if (!(await startServeJob(row, deps.run ?? runServeServiceManager))) {
      ;(deps.start ?? startProfileServe)(row, row.appPath, { launchctl: () => false })
    }
    return { ok: true, result: { id: row.id } }
  }
  const pid = await runtimePid(row.userDataPath)
  if (!(pid > 0)) {
    return { ok: false, error: { message: `"${row.name}" has no running server.` } }
  }
  if (row.id === DEFAULT_APP_ID && readPidFile(row.userDataPath, APP_SERVE_FILE) !== pid) {
    return {
      ok: false,
      error: {
        message:
          'This server was not started by the app or its Restart service at login, so Orca leaves it running. Stop it where it was started.'
      }
    }
  }
  try {
    await (deps.quitCompletely ?? askQuitCompletely)(row.appPath)
  } catch (error) {
    return { ok: false, error: { message: errorMessage(error) } }
  }
  return { ok: true, result: { id: row.id, pid } }
}
