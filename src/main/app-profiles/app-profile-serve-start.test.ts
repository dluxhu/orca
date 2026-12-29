import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  // The links and files that macOS hands to this start before ready.
  const events: [string, string][] = []
  return {
    events,
    on: vi.fn(
      (name: string, listener: (event: { preventDefault: () => void }, value: string) => void) => {
        for (const [eventName, value] of events) {
          if (eventName === name) {
            listener({ preventDefault: () => {} }, value)
          }
        }
      }
    ),
    lock: vi.fn(() => true),
    // Electron never gets ready in a start that lost the single-instance lock.
    whenReady: vi.fn(() => Promise.resolve()),
    release: vi.fn(),
    exit: vi.fn(),
    showErrorBox: vi.fn(),
    runSync: vi.fn((_spec: { program: string; args: string[] }) => ({ code: 0, stdout: '' })),
    spawn: vi.fn((_spec: { program: string; args: string[]; detached?: boolean }) => ({
      unref: () => {}
    }))
  }
})
vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: h.lock,
    releaseSingleInstanceLock: h.release,
    exit: h.exit,
    on: h.on,
    whenReady: h.whenReady
  },
  dialog: { showErrorBox: h.showErrorBox, showMessageBoxSync: vi.fn() }
}))
vi.mock('@orca/process-host', () => ({ runProcessSync: h.runSync, spawnProcess: h.spawn }))
vi.mock('../../cli/app-profiles/app-profile-create', () => ({
  defaultAppOf: () => '/Applications/Orca.app'
}))

import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/app-lifecycle/launch/single-instance-exit-code'
import {
  addJobAttribution,
  APP_STARTED_SERVE_ENV,
  OPEN_WHEN_SERVING_SCRIPT,
  SERVE_STARTED_ARG,
  openProfileInServe,
  profileServeJob,
  startProfileServe,
  waitingServePid
} from './app-profile-serve-start'

const profile = { id: 'work', userDataPath: '/data/work' }
const dir = mkdtempSync(join(tmpdir(), 'serve-start-'))
const job = (unit: string) => ({
  target: 'gui/501/com.example.serve.abc',
  unitPath: unit,
  logPath: join(dir, 'logs', 'serve.log')
})

beforeEach(() => {
  h.events.length = 0
  for (const mock of [h.on, h.lock, h.release, h.exit, h.showErrorBox, h.runSync, h.spawn]) {
    mock.mockClear()
  }
  h.lock.mockReturnValue(true)
  h.whenReady.mockImplementation(() => Promise.resolve())
  h.runSync.mockReturnValue({ code: 0, stdout: '' })
})

describe('profileServeJob', () => {
  it('names the LaunchAgent that serve service install writes for this userData', () => {
    const { target, unitPath } = profileServeJob('/data/work', '/Users/me')
    const label = /\/([^/]+)$/.exec(target)?.[1]
    expect(unitPath).toBe(`/Users/me/Library/LaunchAgents/${label}.plist`)
    expect(label).toMatch(/\.[0-9a-f]+$/)
  })

  it("names the default app's own Restart service at login job", () => {
    const { target, unitPath } = profileServeJob('/data/default', '/Users/me', true)
    expect(target).toMatch(/\/com\.stablyai\.orca\.serve$/)
    expect(unitPath).toBe('/Users/me/Library/LaunchAgents/com.stablyai.orca.serve.plist')
  })
})

describe('startProfileServe', () => {
  const unit = join(dir, 'job.plist')
  writeFileSync(unit, '')

  it('starts the job when the profile keeps running in the background', () => {
    const launchctl = vi.fn(() => true)
    const spawn = vi.fn()
    startProfileServe(profile, '/A/Work.app', { job: job(unit), launchctl, spawn })
    expect(launchctl.mock.calls).toEqual([[['kickstart', 'gui/501/com.example.serve.abc']]])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('loads a job that Stop booted out', () => {
    const launchctl = vi.fn((args: string[]) => args[0] === 'bootstrap')
    startProfileServe(profile, '/A/Work.app', { job: job(unit), launchctl, spawn: vi.fn() })
    expect(launchctl).toHaveBeenLastCalledWith(['bootstrap', 'gui/501', unit])
  })

  it('else starts a supervised orca serve on the saved port, logged like the job', () => {
    const spawn = vi.fn(() => ({ unref: () => {} }))
    startProfileServe(profile, '/A/Work.app', {
      job: job(join(dir, 'none.plist')),
      launchctl: vi.fn(() => false),
      spawn
    })
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        program: '/Applications/Orca.app/Contents/Resources/bin/orca',
        // No --port: serve takes the profile's saved port.
        args: ['--profile', 'work', 'serve', '--supervise', '--no-pairing'],
        detached: true
      })
    )
  })

  it('starts it with the saved serve settings of the profile', () => {
    const root = join(dir, 'profiles')
    const userDataPath = join(root, 'work')
    mkdirSync(userDataPath, { recursive: true })
    writeFileSync(join(userDataPath, 'orca-app-profile.json'), JSON.stringify({ id: 'work' }))
    writeFileSync(
      join(root, 'profiles.json'),
      JSON.stringify({ profiles: [{ id: 'work', serve: { bind: '0.0.0.0', pairing: true } }] })
    )
    vi.stubEnv('ORCA_PROFILES_ROOT', root)
    const spawn = vi.fn((_spec: { args?: readonly string[] }) => ({ unref: () => {} }))
    try {
      startProfileServe({ id: 'work', userDataPath }, '/A/Work.app', {
        job: job(join(dir, 'none.plist')),
        launchctl: vi.fn(() => false),
        spawn
      })
    } finally {
      vi.unstubAllEnvs()
    }
    // Saved settings without refusePublic: false refuse public addresses.
    expect(spawn.mock.calls[0][0].args).toEqual([
      '--profile',
      'work',
      'serve',
      '--supervise',
      '--bind',
      '0.0.0.0',
      '--refuse-public'
    ])
  })

  it("starts the default app's serve without --profile, marked as the app's own", () => {
    const spawn = vi.fn((_spec: { args?: readonly string[]; env?: NodeJS.ProcessEnv }) => ({
      unref: () => {}
    }))
    startProfileServe({ id: 'default', userDataPath: '/data/default' }, '/Applications/Orca.app', {
      job: job(join(dir, 'none.plist')),
      launchctl: vi.fn(() => false),
      spawn
    })
    const [spec] = spawn.mock.calls[0]
    expect(spec.args).toEqual(['serve', '--supervise', '--no-pairing'])
    expect(spec.env?.[APP_STARTED_SERVE_ENV]).toBe('1')
  })
})

describe('openProfileInServe', () => {
  it('hands the start to the serve that holds the profile, and exits without ready', async () => {
    h.lock.mockReturnValue(false)
    h.whenReady.mockImplementation(() => new Promise(() => {}))
    const start = vi.fn()
    expect(openProfileInServe(profile, false, { start })).toBe(true)
    await vi.waitFor(
      () => expect(h.exit).toHaveBeenCalledWith(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE),
      { timeout: 3000 }
    )
    expect(start).not.toHaveBeenCalled()
    expect(h.spawn).not.toHaveBeenCalled()
  })

  it('passes a link that macOS handed over after the lock request on to the serve', async () => {
    h.lock.mockReturnValue(false)
    h.whenReady.mockImplementation(() => new Promise(() => {}))
    h.events.push(['open-url', 'orca://open?x=1'])
    openProfileInServe(profile, false, { start: vi.fn() })
    await vi.waitFor(() => expect(h.exit).toHaveBeenCalled(), { timeout: 3000 })
    const [spec] = h.spawn.mock.calls[0]
    expect(spec.program).toBe('/usr/bin/open')
    expect(spec.args).toEqual(['-n', expect.any(String), '--args', 'orca://open?x=1'])
  })

  it('asks a serve that does not answer yet for nothing: Chromium would kill it after 20 s', async () => {
    const userDataPath = join(dir, 'waiting')
    mkdirSync(userDataPath)
    symlinkSync('host-4321', join(userDataPath, 'SingletonLock'))
    h.runSync.mockReturnValue({ code: 0, stdout: `${process.execPath}\n` })
    const start = vi.fn()
    process.argv.push(SERVE_STARTED_ARG)
    try {
      expect(openProfileInServe({ id: 'work', userDataPath }, false, { start })).toBe(true)
      await vi.waitFor(() => expect(h.exit).toHaveBeenCalledWith(0))
    } finally {
      process.argv.pop()
    }
    expect(h.lock).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(h.spawn.mock.calls[0][0].args[5]).toBe('4321')
  })

  it('starts the serve when none runs, then opens the app once it serves, with the cold start links and files', async () => {
    const start = vi.fn()
    h.events.push(['open-url', 'orca://open?x=1'], ['open-file', '/notes/a.md'])
    expect(openProfileInServe(profile, false, { start })).toBe(true)
    expect(h.release).toHaveBeenCalled()
    expect(start).toHaveBeenCalledWith(profile, expect.any(String))
    await vi.waitFor(() => expect(h.exit).toHaveBeenCalledWith(0))
    const [spec] = h.spawn.mock.calls[0]
    expect(spec.args.slice(0, 2)).toEqual(['-c', OPEN_WHEN_SERVING_SCRIPT])
    expect(spec.args[3]).toBe('/data/work/orca-runtime.json')
    expect(spec.args.slice(-2)).toEqual(['orca://open?x=1', '/notes/a.md'])
  })

  it('after a refresh restarts the running job, without asking it for a window first', async () => {
    const launchctl = vi.fn(() => true)
    const start = vi.fn()
    openProfileInServe(profile, true, { start, launchctl })
    expect(launchctl).toHaveBeenCalledWith(['kickstart', '-k', expect.stringMatching(/^gui\//)])
    expect(h.lock).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(h.exit).toHaveBeenCalledWith(0))
  })

  it('does not start the serve again after a start whose serve never came up', () => {
    const start = vi.fn()
    process.argv.push(SERVE_STARTED_ARG)
    try {
      openProfileInServe(profile, false, { start })
    } finally {
      process.argv.pop()
    }
    expect(start).not.toHaveBeenCalled()
    expect(h.showErrorBox).toHaveBeenCalled()
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('lets the default app run as the desktop app when its started serve never came up', () => {
    const start = vi.fn()
    process.argv.push(SERVE_STARTED_ARG)
    try {
      expect(
        openProfileInServe({ id: 'default', userDataPath: '/data/default' }, false, { start })
      ).toBe(false)
    } finally {
      process.argv.pop()
    }
    expect(start).not.toHaveBeenCalled()
    expect(h.showErrorBox).not.toHaveBeenCalled()
    expect(h.exit).not.toHaveBeenCalled()
  })
})

describe('OPEN_WHEN_SERVING_SCRIPT', () => {
  it('opens the app once a new live serve has written the runtime file', () => {
    const runtime = join(dir, 'orca-runtime.json')
    const log = join(dir, 'open.log')
    writeFileSync(runtime, '{"pid": 1}')
    const open = join(dir, 'open')
    // open logs the runtime file it sees, so the log shows that it waited for the new serve.
    writeFileSync(open, `#!/bin/sh\necho "open $*" >> "${log}"\ncat "${runtime}" >> "${log}"\n`)
    chmodSync(open, 0o755)
    // A live pid that is not the one before: this test's own process.
    execFileSync('/bin/sh', [
      '-c',
      `(sleep 0.3; echo '{"version":1, "pid": ${process.pid}}' > "${runtime}") &`
    ])
    execFileSync('/bin/sh', [
      '-c',
      // The time limit is over at once: `long` holds the wait.
      OPEN_WHEN_SERVING_SCRIPT.replace('/usr/bin/open', open).replace('-lt 150', '-lt 1'),
      '/A/Work.app',
      runtime,
      '1',
      String(process.pid),
      'long',
      'orca://open?x=1'
    ])
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      `open -n /A/Work.app --args ${SERVE_STARTED_ARG} orca://open?x=1`,
      `{"version":1, "pid": ${process.pid}}`
    ])
  })
})

describe('waitingServePid', () => {
  it('trusts neither a pid that another app uses now, nor a runtime file from before the lock', () => {
    const userDataPath = join(dir, 'stale')
    mkdirSync(userDataPath)
    const runtime = join(userDataPath, 'orca-runtime.json')
    // Left by a crash; its pid is alive, as another program.
    writeFileSync(runtime, `{"pid": ${process.pid}}`)
    utimesSync(runtime, 1, 1)
    symlinkSync('host-4321', join(userDataPath, 'SingletonLock'))
    h.runSync.mockReturnValue({ code: 0, stdout: `${process.execPath}\n` })
    expect(waitingServePid(userDataPath)).toBe('4321')
    h.runSync.mockReturnValue({ code: 0, stdout: '/Apps/Home.app/Contents/MacOS/Orca\n' })
    expect(waitingServePid(userDataPath)).toBe('')
    h.runSync.mockReturnValue({ code: 0, stdout: `${process.execPath}\n` })
    // Newer than the lock, whatever the clock says.
    utimesSync(runtime, 4e9, 4e9)
    expect(waitingServePid(userDataPath)).toBe('')
  })
})

describe('addJobAttribution', () => {
  it('lists an older job under the profile app once, after its Label', async () => {
    const unit = join(dir, 'older.plist')
    writeFileSync(
      unit,
      '<dict>\n  <key>Label</key>\n  <string>com.example.serve.abc</string>\n  <key>ProgramArguments</key>\n</dict>\n'
    )
    await addJobAttribution(unit, 'com.example.profile.work')
    await addJobAttribution(unit, 'com.example.profile.work')
    const text = readFileSync(unit, 'utf8')
    expect(text).toContain(
      '<string>com.example.serve.abc</string>\n  <key>AssociatedBundleIdentifiers</key>\n  <array>\n    <string>com.example.profile.work</string>\n  </array>\n  <key>ProgramArguments</key>'
    )
    expect(text.split('AssociatedBundleIdentifiers')).toHaveLength(2)
  })

  it('leaves a missing job alone', async () => {
    await expect(addJobAttribution(join(dir, 'none.plist'), 'x')).resolves.toBeUndefined()
  })
})
