import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installServeService, type ServeServiceDeps } from './serve-service'

describe('orca serve service of an app profile (fork)', () => {
  let home: string
  let bin: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'orca-serve-service-'))
    bin = join(home, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'orca'), '#!/bin/sh\n')
    await chmod(join(bin, 'orca'), 0o755)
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
    run: async () => ({ code: 0, out: '' })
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
})
