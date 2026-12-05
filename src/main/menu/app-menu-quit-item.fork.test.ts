import { describe, expect, it, vi } from 'vitest'

vi.mock('../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))

import { createAppMenuQuitItems } from './app-menu-quit-item'

describe("a profile serve's Quit items (fork)", () => {
  it('puts Quit Completely above Quit; Quit keeps closing only the windows', () => {
    const onQuit = vi.fn()
    const onQuitServeCompletely = vi.fn()
    const items = createAppMenuQuitItems({ onQuit, onQuitServeCompletely }, 'Orca - Work')
    expect(items.map((item) => item.label)).toEqual(['Quit Completely', 'Quit Orca - Work'])
    const click = (index: number): unknown =>
      Reflect.apply(items[index].click ?? (() => {}), undefined, [])
    click(0)
    expect(onQuitServeCompletely).toHaveBeenCalledTimes(1)
    click(1)
    expect(onQuit).toHaveBeenCalledTimes(1)
  })
})
