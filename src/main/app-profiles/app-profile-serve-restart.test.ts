import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  relaunch: vi.fn(),
  spawn: vi.fn((_spec: { program: string; args: string[] }) => ({ unref: () => {} }))
}))
vi.mock('electron', () => ({ app: { getPath: () => '/data/work' } }))
vi.mock('@orca/process-host', () => ({ spawnProcess: h.spawn }))
vi.mock('../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: vi.fn()
}))
vi.mock('../startup/shell-environment/hydrate-shell-path', () => ({
  runWithLaunchPath: (run: () => boolean) => run()
}))
vi.mock('../startup/quit/relaunch-without-no-new-privs', () => ({
  relaunchWithoutNoNewPrivs: () => {
    h.relaunch()
    return true
  }
}))

import { relaunchApp } from '../startup/quit/app-relaunch'
import { findServeSupervisor } from './app-profile-serve-restart'
import { OPEN_WHEN_SERVING_SCRIPT } from './app-profile-serve-start'

const parentRuns = (command: string) => async (_program: string, args: string[]) => ({
  code: 0,
  out: args[1] === 'ppid=' ? `${process.ppid}\n` : `${command}\n`
})

beforeEach(() => {
  h.relaunch.mockClear()
  h.spawn.mockClear()
})

// app.relaunch left a serve with no window and no supervisor, which kept the profile from the serve
// that the supervisor started, and which one Quit Completely did not stop.
describe('a restart of Orca (relaunchApp)', () => {
  it('leaves the start of a supervised serve to its supervisor, and opens the window', async () => {
    await findServeSupervisor(parentRuns('/A/Orca /A/cli.js --profile work serve --supervise'))
    relaunchApp('installed-bundle-replaced')
    expect(h.relaunch).not.toHaveBeenCalled()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    const { program, args } = h.spawn.mock.calls[0][0]
    expect([program, args[0], args[1]]).toEqual(['/bin/sh', '-c', OPEN_WHEN_SERVING_SCRIPT])
    expect(args.slice(4)).toEqual([String(process.pid), String(process.ppid), 'long'])
  })

  it('stays app.relaunch without a supervisor, which nothing would start again', async () => {
    await findServeSupervisor(parentRuns('-zsh'))
    relaunchApp('renderer-request')
    expect(h.relaunch).toHaveBeenCalledTimes(1)
    expect(h.spawn).not.toHaveBeenCalled()
  })
})
