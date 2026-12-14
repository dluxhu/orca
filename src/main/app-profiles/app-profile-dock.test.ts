import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const items: { label: string; click: () => void }[] = []
  return { quit: vi.fn(), items }
})
vi.mock('electron', () => ({
  app: {},
  Menu: {
    buildFromTemplate: (items: { label: string; click: () => void }[]) => {
      h.items.splice(0, h.items.length, ...items)
      return items
    }
  }
}))
vi.mock('../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))
vi.mock('../startup/quit/process-quit-request', () => ({ quitProcess: h.quit }))
vi.mock('../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal', () => ({
  runServeServiceManager: async () => ({ code: 0, out: ' 1\n' })
}))

describe('the Dock tile of a profile serve', () => {
  it('stays hidden for any other serve', async () => {
    vi.resetModules()
    const dock = await import('./app-profile-dock')
    const target = { setActivationPolicy: vi.fn(), dock: { setMenu: vi.fn() } }
    expect(dock.isProfileServe()).toBe(false)
    expect(dock.installProfileDockMenu(vi.fn(), () => null, vi.fn(), target)).toBe(false)
    expect(target.setActivationPolicy).not.toHaveBeenCalled()
  })

  it('keeps the tile, and its menu opens a window or quits completely', async () => {
    vi.resetModules()
    const dock = await import('./app-profile-dock')
    dock.markProfileServe({ target: 'gui/501/job' })
    expect(dock.isProfileServe()).toBe(true)
    const target = { setActivationPolicy: vi.fn(), dock: { setMenu: vi.fn() } }
    const openWindow = vi.fn()
    const quitCompletely = vi.fn()
    expect(dock.installProfileDockMenu(openWindow, () => null, quitCompletely, target)).toBe(true)
    expect(target.setActivationPolicy).toHaveBeenCalledWith('regular')
    expect(target.dock.setMenu).toHaveBeenCalledTimes(1)
    // Upstream's one Quit Completely... item: it stops the terminal sessions and the serve.
    expect(h.items.map((item) => item.label)).toEqual(['Open Window', 'Quit Completely...'])
    h.items[0].click()
    expect(openWindow).toHaveBeenCalledTimes(1)
    h.items[1].click()
    expect(quitCompletely).toHaveBeenCalledTimes(1)
  })
})

describe('recordProfileWindow', () => {
  it("writes the serve's pid while a window shows, and removes it", async () => {
    vi.resetModules()
    const { mkdtempSync, existsSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dock = await import('./app-profile-dock')
    const data = mkdtempSync(join(tmpdir(), 'window-'))
    dock.recordProfileWindow(true, data)
    expect(existsSync(join(data, 'profile-window-open'))).toBe(false)
    dock.markProfileServe({ target: 'gui/501/job' })
    dock.recordProfileWindow(true, data)
    await vi.waitFor(() =>
      expect(readFileSync(join(data, 'profile-window-open'), 'utf8')).toBe(String(process.pid))
    )
    dock.recordProfileWindow(false, data)
    await vi.waitFor(() => expect(existsSync(join(data, 'profile-window-open'))).toBe(false))
  })
})

describe('Quit Completely', () => {
  const run = (parentCommand: string) =>
    vi.fn(async (_program: string, args: string[]) => ({
      code: 0,
      out: args[1] === 'ppid=' ? ' 4000\n' : `${parentCommand}\n`
    }))

  it('stops a supervised serve through its supervisor, which then does not start it again', async () => {
    const { quitServeCompletely, serveStopTarget } = await import('./app-profile-dock')
    const supervised = run('/A/Orca /A/cli/index.js --profile work serve --supervise --no-pairing')
    expect(await serveStopTarget(4242, supervised)).toBe(4000)
    const kill = vi.fn()
    const quit = vi.fn()
    await quitServeCompletely({ run: supervised, kill, quit })
    expect(kill).toHaveBeenCalledWith(4000)
    expect(quit).not.toHaveBeenCalled()
  })

  it('quits a serve started by hand itself', async () => {
    const { quitServeCompletely, serveStopTarget } = await import('./app-profile-dock')
    const byHand = run('-zsh')
    expect(await serveStopTarget(4242, byHand)).toBe(4242)
    const kill = vi.fn()
    const quit = vi.fn()
    await quitServeCompletely({ run: byHand, kill, quit })
    expect(quit).toHaveBeenCalledTimes(1)
    expect(kill).not.toHaveBeenCalled()
  })

  it('unloads the login job first, whose supervisor would start a new serve after this one', async () => {
    vi.resetModules()
    const dock = await import('./app-profile-dock')
    dock.markProfileServe({ target: 'gui/501/com.stablyai.orca.serve.abc' })
    // The login job waits in standby; this serve was started by hand.
    const byHand = run('-zsh')
    const kill = vi.fn()
    const quit = vi.fn()
    await dock.quitServeCompletely({ run: byHand, kill, quit })
    expect(byHand.mock.calls[0]).toEqual([
      '/bin/launchctl',
      ['bootout', 'gui/501/com.stablyai.orca.serve.abc']
    ])
    expect(quit).toHaveBeenCalledTimes(1)
  })
})
