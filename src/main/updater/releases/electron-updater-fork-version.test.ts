import { EventEmitter } from 'node:events'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'

// Fork patch dlux/fork-release-channel: config/patches/electron-updater@6.8.12.patch orders `+dlux.N`.
// Without it, an installed `+dlux.1` is never offered `+dlux.2`.
const requireHere = createRequire(import.meta.url)
const electronId = createRequire(requireHere.resolve('electron-updater')).resolve('electron')

type MacUpdater = EventEmitter & {
  autoDownload: boolean
  httpExecutor: object
  logger: null
  setFeedURL: (options: object) => void
  checkForUpdates: () => Promise<{ isUpdateAvailable: boolean }>
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

// vi.mock cannot reach the installed library's own require('electron'), so swap Node's cache entry while it constructs.
function createUpdater(version: string): MacUpdater {
  const previous = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: { autoUpdater: new EventEmitter() }
  })
  try {
    const library: ElectronUpdater = requireHere('electron-updater')
    const updater = new library.MacUpdater(undefined, {
      version,
      isPackaged: true,
      userDataPath: tmpdir(),
      whenReady: async () => {}
    })
    updater.logger = null
    updater.autoDownload = false
    return updater
  } finally {
    if (previous) {
      requireHere.cache[electronId] = previous
    } else {
      delete requireHere.cache[electronId]
    }
  }
}

it.each([
  ['1.4.323-dlux.4', '1.4.329+dlux.1', true],
  ['1.4.329-dlux.4', '1.4.329+dlux.1', true],
  ['1.4.329', '1.4.329+dlux.1', true],
  ['1.4.329+dlux.1', '1.4.329+dlux.2', true],
  ['1.4.329+dlux.9', '1.4.329+dlux.10', true],
  ['1.4.329+dlux.10', '1.4.330+dlux.1', true],
  ['1.4.329+dlux.2', '1.4.329+dlux.2', false],
  ['1.4.329+dlux.2', '1.4.329+dlux.1', false],
  ['1.4.329+dlux.1', '1.4.329', false],
  ['1.4.329+aaaaaaaaaaaa', '1.4.329+bbbbbbbbbbbb', false]
])('installed %s, feed %s: offered %s', async (installed, latest, offered) => {
  const updater = createUpdater(installed)
  updater.httpExecutor = {
    request: async () =>
      JSON.stringify({ version: latest, files: [{ url: `orca-${latest}-mac.zip`, sha512: 'x' }] })
  }
  updater.setFeedURL({ provider: 'generic', url: 'https://example.invalid' })
  expect((await updater.checkForUpdates()).isUpdateAvailable).toBe(offered)
})
