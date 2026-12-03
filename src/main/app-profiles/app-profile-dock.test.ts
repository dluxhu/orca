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

describe('the Dock tile of a profile serve', () => {
  it('stays hidden for any other serve', async () => {
    vi.resetModules()
    const dock = await import('./app-profile-dock')
    const target = { setActivationPolicy: vi.fn(), dock: { setMenu: vi.fn() } }
    expect(dock.keepsDockTileWithoutWindow()).toBe(false)
    expect(dock.installProfileDockMenu(vi.fn(), () => null, target)).toBe(false)
    expect(target.setActivationPolicy).not.toHaveBeenCalled()
  })

  it('keeps the tile, and its menu opens a window or stops the serve', async () => {
    vi.resetModules()
    const dock = await import('./app-profile-dock')
    dock.markProfileServe()
    expect(dock.keepsDockTileWithoutWindow()).toBe(true)
    const target = { setActivationPolicy: vi.fn(), dock: { setMenu: vi.fn() } }
    const openWindow = vi.fn()
    expect(dock.installProfileDockMenu(openWindow, () => null, target)).toBe(true)
    expect(target.setActivationPolicy).toHaveBeenCalledWith('regular')
    expect(target.dock.setMenu).toHaveBeenCalledTimes(1)
    expect(h.items.map((item) => item.label)).toEqual(['Open Window', 'Stop'])
    h.items[0].click()
    expect(openWindow).toHaveBeenCalledTimes(1)
    h.items[1].click()
    expect(h.quit).toHaveBeenCalledTimes(1)
  })
})
