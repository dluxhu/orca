import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installServeService, uninstallServeService, type ServeServiceDeps } from './serve-service'
import { rememberTerminalProfileServe } from './serve-terminal-profile'
import { resolveServiceCommand } from '../runtime/app-launch/serve-app-launcher'
import { serveSupervisorBrakePath } from '../runtime/serve/supervision/serve-supervisor-brake'

describe('orca serve service', () => {
  let home: string
  let bin: string
  let calls: string[]

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'orca-serve-service-'))
    bin = join(home, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'orca'), '#!/bin/sh\n')
    await chmod(join(bin, 'orca'), 0o755)
    await writeFile(join(bin, 'orca-ide'), '#!/bin/sh\n')
    await chmod(join(bin, 'orca-ide'), 0o755)
    calls = []
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  const deps = (platform: NodeJS.Platform): ServeServiceDeps => ({
    platform,
    env: {
      PATH: ['/nonexistent', bin].join(delimiter),
      ORCA_USER_DATA_PATH: join(home, 'profile'),
      ELECTRON_RUN_AS_NODE: '1'
    },
    homeDir: home,
    uid: 501,
    run: async (program, args) => {
      const line = [program, ...args].join(' ')
      calls.push(line)
      return { code: 0, out: '' }
    }
  })

  it('installs and loads a LaunchAgent, clearing an old give-up', async () => {
    await mkdir(join(home, 'profile'))
    await writeFile(serveSupervisorBrakePath(join(home, 'profile')), '{}')
    const result = await installServeService({ command: null, dryRun: false }, deps('darwin'))
    const unitPath = String(result.unitPath)
    expect(await readFile(unitPath, 'utf8')).toContain(`<string>${join(bin, 'orca')}</string>`)
    expect(calls).toEqual([
      expect.stringMatching(/^launchctl bootout gui\/501\/com\.stablyai\.orca\.serve\./),
      `launchctl bootstrap gui/501 ${unitPath}`
    ])
    expect(existsSync(serveSupervisorBrakePath(join(home, 'profile')))).toBe(false)
  })

  it("gives an app profile's LaunchAgent the caller's HOME and agent folders", async () => {
    // launchd starts a unit with the login HOME; without these the server writes the shared configs.
    const profile = join(home, 'profile')
    await mkdir(profile)
    const d = deps('darwin')
    d.env = { ...d.env, HOME: join(home, 'test-home'), CODEX_HOME: join(home, 'codex'), USER: 'u' }
    const plain = String((await installServeService({ command: null, dryRun: true }, d)).content)
    expect(plain).not.toContain('<key>HOME</key>')
    await writeFile(join(profile, 'orca-app-profile.json'), '{"id":"work"}')
    const unit = String((await installServeService({ command: null, dryRun: true }, d)).content)
    expect(unit).toContain(`<key>HOME</key>\n    <string>${join(home, 'test-home')}</string>`)
    expect(unit).toContain(`<key>CODEX_HOME</key>\n    <string>${join(home, 'codex')}</string>`)
    expect(unit).not.toContain('<key>USER</key>')
    // The profile's own folders, as the CLI set them for its target.
    d.env = { ...d.env, ORCA_HOME_DIR: join(profile, 'orca-home') }
    const withHomes = String(
      (await installServeService({ command: null, dryRun: true }, d)).content
    )
    expect(withHomes).toContain(
      `<key>ORCA_HOME_DIR</key>\n    <string>${join(profile, 'orca-home')}</string>`
    )
  })

  it("lists an app profile's LaunchAgent under the profile app in Login Items (fork)", async () => {
    const profile = join(home, 'profile')
    await mkdir(profile)
    const d = deps('darwin')
    const plain = String((await installServeService({ command: null, dryRun: true }, d)).content)
    expect(plain).not.toContain('AssociatedBundleIdentifiers')
    await writeFile(join(profile, 'orca-app-profile.json'), '{"id":"work"}')
    // The registry is next to the profile's userData folder.
    await writeFile(
      join(home, 'profiles.json'),
      JSON.stringify({
        version: 1,
        profiles: [{ id: 'work', bundleId: 'com.example.profile.work' }]
      })
    )
    const unit = String((await installServeService({ command: null, dryRun: true }, d)).content)
    expect(unit).toContain(
      '<key>AssociatedBundleIdentifiers</key>\n  <array>\n    <string>com.example.profile.work</string>\n  </array>'
    )
  })

  it('uninstalls by stopping the service and removing the unit', async () => {
    const d = deps('linux')
    const result = await installServeService({ command: null, dryRun: false }, d)
    calls = []
    await expect(uninstallServeService(d)).resolves.toMatchObject({ removed: true })
    expect(existsSync(String(result.unitPath))).toBe(false)
    expect(calls).toEqual([
      `systemctl --user disable --now ${String(result.name)}`,
      'systemctl --user daemon-reload'
    ])
  })

  it('a terminal serve of a profile writes its login job (fork)', async () => {
    const d = deps('darwin')
    await mkdir(join(home, 'profile'), { recursive: true })
    await writeFile(join(home, 'profile', 'orca-app-profile.json'), JSON.stringify({ id: 'work' }))
    await rememberTerminalProfileServe({ port: '6900', bind: null, refusePublic: true }, d)
    const unit = join(home, 'Library', 'LaunchAgents')
    const [plist] = await import('node:fs/promises').then((fs) => fs.readdir(unit))
    const content = await readFile(join(unit, plist), 'utf8')
    expect(content).toContain('<string>6900</string>')
    expect(content).toContain('<string>--refuse-public</string>')
    // Written, not started.
    expect(calls).toEqual([])
    // Only "Restart service at login": Quit never stops a profile's serve.
    expect(existsSync(join(home, 'profile', 'keep-running-in-background'))).toBe(false)
  })

  it('a terminal serve of the default app changes nothing (fork)', async () => {
    await rememberTerminalProfileServe({ port: null }, deps('darwin'))
    expect(existsSync(join(home, 'Library', 'LaunchAgents'))).toBe(false)
    expect(existsSync(join(home, 'profile', 'keep-running-in-background'))).toBe(false)
  })

  it('changes only the LaunchAgent file with --no-start and --keep-running (fork)', async () => {
    const d = deps('darwin')
    const result = await installServeService({ command: null, dryRun: false, start: false }, d)
    await expect(uninstallServeService(d, { keepRunning: true })).resolves.toMatchObject({
      removed: true
    })
    expect(existsSync(String(result.unitPath))).toBe(false)
    // No launchctl step: a running server keeps running, a stopped one stays stopped.
    expect(calls).toEqual([])
    // No copy of the unit anywhere: the one-off job without a login item is gone.
    expect(existsSync(join(home, 'profile', 'serve-service-unit.plist'))).toBe(false)
  })

  it('skips a profile launcher and refuses a bare Linux orca', async () => {
    const scoped = join(home, 'profile', 'cli', 'bin')
    await mkdir(scoped, { recursive: true })
    await writeFile(join(scoped, 'orca'), '#!/bin/sh\n')
    await chmod(join(scoped, 'orca'), 0o755)
    expect(
      resolveServiceCommand(null, {
        platform: 'darwin',
        env: { PATH: [scoped, bin].join(delimiter), ORCA_USER_DATA_PATH: join(home, 'profile') }
      })
    ).toBe(join(bin, 'orca'))
    // Linux takes only orca-ide, never a bare `orca` (often the screen reader).
    const onlyOrca = join(home, 'only-orca')
    await mkdir(onlyOrca)
    await writeFile(join(onlyOrca, 'orca'), '#!/bin/sh\n')
    await chmod(join(onlyOrca, 'orca'), 0o755)
    expect(() =>
      resolveServiceCommand(null, {
        platform: 'linux',
        env: { PATH: onlyOrca, ORCA_USER_DATA_PATH: join(home, 'profile') }
      })
    ).toThrow(/PATH/)
  })
})
