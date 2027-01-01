// Every restart of a profile's serve, or of the default app's own serve, goes through its
// supervisor. app.relaunch would start a second serve with no supervisor and no window; it holds the
// profile, so the one that the supervisor starts cannot. See docs/fork/profiles-design.md, section 7.
import { spawnProcess } from '@orca/process-host'
import { dirname, resolve } from 'node:path'
import { app } from 'electron'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { runServeServiceManager } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import { serveStopTarget } from './app-profile-dock'
import { OPEN_WHEN_SERVING_SCRIPT } from './app-profile-serve-start'

let supervisorPid: number | null = null

/** Once at the start of such a serve: a restart must not wait for `ps`. */
export async function findServeSupervisor(run = runServeServiceManager): Promise<void> {
  const target = await serveStopTarget(process.pid, run)
  supervisorPid = target === process.pid ? null : target
}

/** The `serve --supervise` parent, while it runs; null in any other process. */
export function serveSupervisorPid(): number | null {
  return process.ppid === supervisorPid ? supervisorPid : null
}

/**
 * Registers the restart of this serve; the caller then quits. The supervisor starts the serve again:
 * `orca serve` first updates the profile app (app-profile-serve-refresh.ts). The script then opens
 * the window, however long that takes. False: no supervisor would start this process again.
 */
export function registerServeRestart(): boolean {
  const supervisor = serveSupervisorPid()
  if (supervisor === null) {
    return false
  }
  openWindowWhenServing(String(process.pid), supervisor)
  return true
}

/** Opens this app's window once a serve with another pid than `before` answers, however long that takes. */
export function openWindowWhenServing(before: string, supervisor: number): void {
  const bundle = resolve(dirname(process.execPath), '..', '..')
  const runtime = getRuntimeMetadataPath(app.getPath('userData'))
  spawnProcess({
    program: '/bin/sh',
    args: ['-c', OPEN_WHEN_SERVING_SCRIPT, bundle, runtime, before, String(supervisor), 'long'],
    detached: true,
    stdio: 'ignore'
  }).unref()
}
