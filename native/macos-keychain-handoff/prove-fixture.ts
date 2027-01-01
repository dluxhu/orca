// The scratch HOME, keychain folder, default app and profile app of prove-handoff.ts.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { buildProfileBundle } from '../../src/cli/app-profiles/app-profile-bundle'
import { runTool } from '../../src/cli/app-profiles/app-profile-create'

const here = import.meta.dirname
export const ID = 'proof'

const [zip, headers] = process.argv.slice(2)
export const work = mkdtempSync('/private/tmp/orca-kc-proof.')
export const home = join(work, 'home')
export const keychain = join(home, 'Library', 'Keychains', 'proof.keychain-db')
mkdirSync(join(home, 'Library', 'Preferences'), { recursive: true })
mkdirSync(join(home, 'Library', 'Keychains'))
process.env.HOME = home
export const tool = (program: string, ...args: string[]): string =>
  execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
process.on('exit', () => {
  try {
    tool('/usr/bin/security', 'delete-keychain', keychain)
  } catch {
    // It was not made yet.
  }
  rmSync(work, { recursive: true, force: true })
})

const addon = (source: string, target: string, ...flags: string[]): void => {
  tool(
    '/bin/sh',
    '-c',
    'clang -Wall -Wextra -Wno-deprecated-declarations -bundle -undefined dynamic_lookup -framework Security -framework CoreFoundation "$@"',
    'clang',
    ...flags,
    `-I${headers}`,
    join(here, source),
    '-o',
    target
  )
}

// The default app: Electron with an app.asar that runs the real start code of a profile's serve.
export const defaultApp = join(work, 'Default.app')
const contents = join(defaultApp, 'Contents')
export const resources = join(contents, 'Resources')
const guard = join(work, 'guard.node')
export const sealed = join(work, 'login.sealed')
tool('/usr/bin/ditto', '-xk', zip, join(work, 'dist'))
renameSync(join(work, 'dist', 'Electron.app'), defaultApp)
rmSync(join(resources, 'default_app.asar'))
addon('prove-guard.c', guard)
addon('keychain-handoff.c', join(resources, 'orca_keychain_handoff.node'), '-DHANDOFF_STOP_TEST')
mkdirSync(join(resources, 'app.asar.unpacked'))
mkdirSync(join(resources, 'profile-template'))
writeFileSync(join(work, 'true.c'), 'int main(void) { return 0; }')
tool(
  '/usr/bin/clang',
  join(work, 'true.c'),
  '-o',
  join(resources, 'profile-template', 'orca-notification-status')
)
const source = join(work, 'source')
mkdirSync(source)
tool(
  join(here, '../../node_modules/.bin/bun'),
  'build',
  join(here, '../../src/main/app-profiles/app-profile-refresh.ts'),
  '--target=node',
  '--format=cjs',
  '--external=electron',
  `--outfile=${join(source, 'refresh.cjs')}`
)
writeFileSync(join(source, 'package.json'), '{"name":"proof","version":"1.0.0","main":"main.js"}')
copyFileSync(join(here, 'prove-app-main.cjs'), join(source, 'main.js'))
Object.assign(process.env, { PROOF_GUARD: guard, PROOF_KEYCHAIN: keychain, PROOF_SEALED: sealed })
const asar: { createPackage: (from: string, to: string) => Promise<void> } = createRequire(
  import.meta.url
)('@electron/asar')
await asar.createPackage(source, join(resources, 'app.asar'))
const jit = join(work, 'jit.plist')
writeFileSync(
  jit,
  '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>'
)
// Electron's Intel build has no signatures, and codesign signs an app only when its inner parts are signed.
for (const entry of readdirSync(join(contents, 'Frameworks'))) {
  const path = join(contents, 'Frameworks', entry)
  const flags = entry.endsWith('.app') ? ['--entitlements', jit] : ['--deep']
  tool('/usr/bin/codesign', '--force', '-s', '-', ...flags, path)
}
const plist = join(contents, 'Info.plist')
tool('/usr/bin/plutil', '-replace', 'LSUIElement', '-bool', 'true', plist)
export let release = 0
/** A new release of the default app whose runtime differs, so the profile app is built again. */
export const update = (): void => {
  release++
  tool('/usr/bin/plutil', '-replace', 'ProofRuntime', '-string', String(release), plist)
  tool('/usr/bin/plutil', '-replace', 'CFBundleVersion', '-string', String(release), plist)
  tool('/usr/bin/codesign', '--force', '-s', '-', '--entitlements', jit, defaultApp)
}
update()
export const apps = join(work, 'apps')
export const data = join(work, 'data', ID)
export const live = join(apps, 'Proof.app')
mkdirSync(apps)
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'orca-app-profile.json'), `{"id":"${ID}"}`)
const scratch = mkdtempSync(join(work, 'scratch.'))
buildProfileBundle(
  defaultApp,
  join(scratch, 'Proof.app'),
  { id: ID, name: 'Proof' },
  runTool,
  scratch
)
renameSync(join(scratch, 'Proof.app'), live)
