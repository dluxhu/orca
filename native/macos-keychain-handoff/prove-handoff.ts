// Proof of the Keychain handoff with real Electron, real signatures and the real refresh code:
// a stop after each step, then a normal start must open the saved login with the same key.
// It works only in a scratch HOME with its own keychain, with Keychain UI off, and shows no window.
// Usage: node_modules/.bin/bun native/macos-keychain-handoff/prove-handoff.ts <electron darwin zip> <folder with node_api.h>
import { spawn } from 'node:child_process'
import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { settlePreRefresh } from '../../src/cli/app-profiles/app-profile-bundle-refresh'
import { announceHandoff } from '../../src/cli/app-profiles/app-profile-keychain-handoff'
import {
  apps,
  data,
  defaultApp,
  home,
  ID,
  keychain,
  live,
  release,
  resources,
  sealed,
  tool,
  update,
  work
} from './prove-fixture'

type Ended = { out: string; err: string; signal: string | null }
const start = (program: string, args: string[]): Promise<Ended> =>
  new Promise((done) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000 })
    const ended: Ended = { out: '', err: '', signal: null }
    child.stdout.on('data', (chunk: Buffer) => (ended.out += String(chunk)))
    child.stderr.on('data', (chunk: Buffer) => (ended.err += String(chunk)))
    child.on('error', (error) => done({ ...ended, out: error.message }))
    child.on('close', (_code, signal) => done({ ...ended, out: ended.out.trim(), signal }))
  })
const electron = (...flags: string[]): Promise<Ended> =>
  start(join(live, 'Contents', 'MacOS', 'Electron'), [
    `--user-data-dir=${data}`,
    '--disable-gpu',
    ...flags
  ])
const refresh = (by = 'app'): Promise<Ended> =>
  start(process.execPath, [
    join(import.meta.dirname, 'prove-refresh.ts'),
    live,
    defaultApp,
    data,
    by
  ])
const runtimeOf = (bundle: string): string =>
  tool(
    '/usr/bin/plutil',
    '-extract',
    'ProofRuntime',
    'raw',
    join(bundle, 'Contents', 'Info.plist')
  ).trim()
const has = (name: string): boolean => {
  try {
    tool('/usr/bin/security', 'find-generic-password', '-s', name, keychain)
    return true
  } catch {
    return false
  }
}
const items = (): string =>
  [
    has(`orca-${ID} Safe Storage`) ? 'real' : '',
    has(`orca-${ID} Safe Storage (update)`) ? 'temporary' : ''
  ]
    .filter(Boolean)
    .join(' + ') || 'none'

let failed = 0
const check = (name: string, seen: string, ok: boolean): void => {
  failed += ok ? 0 : 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${seen}`)
}
const opens = async (name: string, before = ''): Promise<void> => {
  const { out, err } = await electron('--gate')
  const pending = existsSync(join(data, 'profile-keychain-handoff'))
  const seen = `${before}normal start: ${out || err.trim().split('\n').at(-1)}; items: ${items()}`
  check(name, seen, out === 'saved login 42' && items() === 'real' && !pending)
}

tool('/usr/bin/security', 'create-keychain', '-p', 'proof', keychain)
tool('/usr/bin/security', 'set-keychain-settings', keychain)
tool('/usr/bin/security', 'unlock-keychain', '-p', 'proof', keychain)
// Only in the scratch HOME; main.js checks it before it uses safeStorage.
tool('/usr/bin/security', 'default-keychain', '-s', keychain)

const scenarios: Record<string, () => Promise<void>> = {
  async update() {
    check('first start', (await electron('--gate')).out, existsSync(sealed))
    for (const round of [1, 2]) {
      update()
      const { out, err } = await refresh()
      await opens(`update ${round}`, `${out}${err}; `)
    }
  },
  async stops() {
    for (const all of ['', ' all']) {
      for (let step = 0; step <= 6; step++) {
        update()
        writeFileSync(join(home, 'handoff-stop'), `${step}${all}`)
        const { signal } = await refresh()
        const stopped = `items after the stop: ${items()}${signal ? `, refresh ended by ${signal}` : ''}; `
        if (all) {
          // The next app start: a refresh check, then the serve.
          await opens(`power cut after step ${step}`, stopped)
          await refresh()
        } else {
          await opens(`handoff killed after step ${step}, one retry`, stopped)
        }
      }
    }
    update()
    announceHandoff(defaultApp, data)
    await refresh()
    await opens('stop before the swap')
    // This start removes the previous bundle.
    await refresh()
    update()
    announceHandoff(defaultApp, data)
    renameSync(live, `${live}.pre-refresh`)
    settlePreRefresh(apps, ID, false)
    await refresh()
    await opens('stop between the two renames')
  },
  async refusals() {
    // The previous build cannot give the key: as today, one prompt; here a refusal.
    update()
    writeFileSync(join(home, 'handoff-stop'), '0 all')
    await refresh()
    const previous = `${live}.pre-refresh`
    const pristine = join(work, 'pristine')
    renameSync(previous, pristine)
    const gone = await electron('--gate')
    check(
      'previous build is gone',
      `${gone.out}; items: ${items()}`,
      gone.out.startsWith('NO KEY') && items() === 'real'
    )
    renameSync(pristine, previous)
    writeFileSync(join(data, 'profile-keychain-handoff'), '')
    await opens('previous build is back')
    // `give` for any other caller.
    update()
    writeFileSync(join(home, 'handoff-stop'), '0 all')
    await refresh()
    const old = join(previous, 'Contents', 'MacOS', 'Electron')
    const give = [
      '-e',
      'process.exit(require(process.argv[1]).give())',
      join(resources, 'orca_keychain_handoff.node')
    ]
    process.env.ELECTRON_RUN_AS_NODE = '1'
    const asked = await start(old, give)
    const node = await start(join(live, 'Contents', 'MacOS', 'Electron'), give)
    delete process.env.ELECTRON_RUN_AS_NODE
    check(
      'give refuses a caller that is no profile app, and a build that is not the previous one',
      `${asked.out.length} and ${node.out.length} bytes`,
      asked.out === '' && node.out === ''
    )
    await opens('and the handoff goes on')
    // A locked keychain: nothing changes, and the handoff goes on after the unlock.
    update()
    tool('/usr/bin/security', 'lock-keychain', keychain)
    const locked = await refresh()
    const waits = existsSync(join(data, 'profile-keychain-handoff'))
    tool('/usr/bin/security', 'unlock-keychain', '-p', 'proof', keychain)
    await opens('locked keychain, then unlocked', `${locked.out}, pending ${waits}; `)
    // Locked while only the temporary item is there: no start, and no new key.
    update()
    writeFileSync(join(home, 'handoff-stop'), '3 all')
    await refresh()
    tool('/usr/bin/security', 'lock-keychain', keychain)
    const blocked = await electron('--gate')
    check(
      'only the temporary item, locked',
      `${blocked.err.trim().split('\n').at(-1)}; items: ${items()}`,
      blocked.out === '' && items() === 'temporary'
    )
    tool('/usr/bin/security', 'unlock-keychain', '-p', 'proof', keychain)
    await opens('and after the unlock')
  },
  async serve() {
    // The refresh of `orca serve`: nobody may be there to answer macOS.
    update()
    const { out } = await refresh('serve')
    await opens('update by orca serve', `${out}; `)
    const before = runtimeOf(live)
    update()
    writeFileSync(join(home, 'handoff-stop'), '7')
    const { err } = await refresh('serve')
    const kept = runtimeOf(live) === before
    check('previous build does not answer', err.trim(), kept && items() === 'real')
    await opens('and its own build is back')
    await refresh('serve')
    check('the next one updates', runtimeOf(live), runtimeOf(live) === String(release))
    await opens('and opens the login')
    // The real item is the new build's already: the previous one must not come back.
    update()
    writeFileSync(join(home, 'handoff-stop'), '4 all')
    await refresh('serve')
    tool('/usr/bin/security', 'lock-keychain', keychain)
    await refresh('serve')
    const stays = runtimeOf(live) === String(release)
    tool('/usr/bin/security', 'unlock-keychain', '-p', 'proof', keychain)
    check('stop after step 4, then locked', `new build stays: ${stays}`, stays)
    await opens('and after the unlock')
  },
  async late() {
    // A server that runs on across an update opens a login for the first time after it.
    const server = electron('--gate', '--late')
    while (!existsSync(join(data, 'holding'))) {
      await new Promise((done) => setTimeout(done, 50))
    }
    update()
    const { out } = await refresh()
    writeFileSync(join(data, 'go'), '')
    const seen = (await server).out
    check('a running server after an update', `${out}; ${seen}`, seen === 'saved login 42 twice')
    await opens('and the new build')
  },
  async races() {
    for (let round = 1; round <= 8; round++) {
      update()
      const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
      const ended = await Promise.all([
        refresh(),
        refresh(),
        pause(round * 150).then(() => electron('--gate')),
        pause(round * 300).then(() => electron('--gate'))
      ])
      const seen = ended.map(({ out, err }) => out || err.trim().split('\n').at(-1)).join(' | ')
      check(`race ${round}`, seen, !seen.includes('NO KEY'))
      await opens(`race ${round}`)
    }
  },
  async idle() {
    // A start that opens a window elsewhere must not touch the Keychain itself.
    tool('/usr/bin/security', 'delete-generic-password', '-s', `orca-${ID} Safe Storage`, keychain)
    await electron('--idle')
    check('a start that only hands over makes no item', items(), items() === 'none')
    update()
    const { out } = await refresh()
    check('a profile without a key', `${out}; items: ${items()}`, items() === 'none')
  }
}
const names = process.argv.slice(4)
await scenarios.update()
for (const name of names.length > 0
  ? names
  : ['stops', 'refusals', 'serve', 'late', 'races', 'idle']) {
  await scenarios[name]()
}
console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
