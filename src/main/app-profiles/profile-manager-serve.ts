// The Profile Manager's changes of a profile's serve that run in its own process: Keep running in
// the background, Stop and Start. See docs/fork/profiles-design.md, section 4.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KEEP_RUNNING_FILE } from '../../shared/app-profiles/app-profile-paths'
import type {
  AppProfileChange,
  AppProfileReply,
  AppProfileRow
} from '../../shared/app-profiles/app-profile-rules'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { startProfileServe } from './app-profile-serve-start'
import {
  runServeServiceManager,
  type ServeServiceRun
} from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'

type ServeChange = Extract<AppProfileChange, { kind: 'keep-running' | 'stop' | 'start' }>

async function runtimePid(userDataPath: string): Promise<number> {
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

/** The process to stop: the serve's `serve --supervise` parent, else the serve (one started by hand). */
async function stopTarget(pid: number, run: ServeServiceRun): Promise<number> {
  const parent = Number((await run('/bin/ps', ['-o', 'ppid=', '-p', String(pid)])).out.trim())
  if (!(parent > 1)) {
    return pid
  }
  const command = (await run('/bin/ps', ['-o', 'command=', '-p', String(parent)])).out
  // The supervisor starts a signaled serve again; signaled itself, it stops the serve and exits.
  return / serve( .*)? --supervise/.test(command) ? parent : pid
}

/**
 * Keep running in the background: the flag file in the profile's userData. Stop: a SIGTERM to the
 * profile's serve supervisor (or a hand-started serve), which stops the serve (its windows close)
 * and exits cleanly, so a login job does not restart it; the settings stay, so the next login starts it again. Start: as an app start does,
 * without a window. Not for the default app, a desktop app.
 */
export async function changeProfileServe(
  change: ServeChange,
  rows: readonly AppProfileRow[],
  deps: {
    start?: typeof startProfileServe
    kill?: (pid: number) => void
    run?: ServeServiceRun
  } = {}
): Promise<AppProfileReply> {
  const row = rows.find((candidate) => candidate.id === change.id)
  if (!row || row.id === 'default') {
    return { ok: false, error: { message: `No profile "${change.id}".` } }
  }
  if (change.kind === 'keep-running') {
    const flag = join(row.userDataPath, KEEP_RUNNING_FILE)
    if (change.enabled) {
      await mkdir(row.userDataPath, { recursive: true })
      await writeFile(flag, '')
    } else {
      await rm(flag, { force: true })
    }
    return { ok: true, result: { id: row.id, keepRunning: change.enabled } }
  }
  if (change.kind === 'start') {
    ;(deps.start ?? startProfileServe)(row, row.appPath)
    return { ok: true, result: { id: row.id } }
  }
  const pid = await runtimePid(row.userDataPath)
  if (!(pid > 0)) {
    return { ok: false, error: { message: `"${row.name}" has no running server.` } }
  }
  const target = await stopTarget(pid, deps.run ?? runServeServiceManager)
  ;(deps.kill ?? ((process_: number) => process.kill(process_, 'SIGTERM')))(target)
  return { ok: true, result: { id: row.id, pid: target } }
}
