// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { OwnAppProfile } from '../../../../../shared/app-profiles/app-profile-rules'

const h = vi.hoisted((): { platform: NodeJS.Platform } => ({ platform: 'darwin' }))
vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: () => h.platform
}))
vi.mock('@/app-shell/platform/web-client-location', () => ({ isWebClientLocation: () => false }))

import { AppIconSetting, appIconSettingOf, savedAppIcon } from './AppearanceIconChooser'

const base: OwnAppProfile = {
  id: 'default',
  name: 'Default',
  enabled: false,
  port: 6768,
  otherPorts: [],
  defaultPort: 6768,
  serverRuns: false,
  keepRunning: null,
  openAtLogin: false,
  userDataPath: '/data/default'
}
let own: OwnAppProfile
const getOwnProfile = vi.fn(async () => own)
const setOwnIcon = vi.fn()
const ownIconPreview = vi.fn()
const chooseOwnIconFile = vi.fn()

beforeEach(() => {
  h.platform = 'darwin'
  own = base
  getOwnProfile.mockClear()
  setOwnIcon.mockReset().mockResolvedValue({ ok: true, result: {} })
  ownIconPreview.mockReset().mockResolvedValue({ ok: true, result: { png: 'UE5H' } })
  chooseOwnIconFile.mockReset().mockResolvedValue('/Users/me/base.png')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      appProfiles: { getOwnProfile, setOwnIcon, ownIconPreview, chooseOwnIconFile },
      appIcon: { readCustomPreview: vi.fn(async () => null) }
    }
  })
})

afterEach(cleanup)

const show = (value: 'classic' | 'watercolor' | 'blue' | 'custom', onChange = vi.fn()) => {
  render(
    <TooltipProvider>
      <AppIconSetting value={value} onChange={onChange} />
    </TooltipProvider>
  )
  return onChange
}
const checked = (name: string): string | null =>
  screen.getByRole('radio', { name }).getAttribute('aria-checked')

describe('savedAppIcon and appIconSettingOf', () => {
  it('reads the kept icon first, else the appIcon setting with no badge', () => {
    expect(savedAppIcon(base, 'blue')).toEqual({ kind: 'none', base: 'blue' })
    expect(savedAppIcon({ ...base, customIconPath: '/c.png' }, 'custom')).toEqual({
      kind: 'file',
      path: '/c.png'
    })
    // The imported file is gone: main shows Classic, so the choice does too.
    expect(savedAppIcon(base, 'custom')).toEqual({ kind: 'none', base: 'classic' })
    const icon = { kind: 'badge', text: 'D', style: 'ref-match', base: 'custom' } as const
    expect(savedAppIcon({ ...base, icon }, 'classic')).toEqual({
      kind: 'badge',
      text: 'D',
      style: 'ref-match',
      base: '/data/default/profile-icon-base.png'
    })
  })

  it('keeps upstream`s setting alone only for the default app with no badge on a built-in base', () => {
    expect(appIconSettingOf(base, { kind: 'none', base: 'blue' })).toBe('blue')
    expect(appIconSettingOf(base, { kind: 'badge', text: 'D', base: 'blue' })).toBe('classic')
    expect(appIconSettingOf(base, { kind: 'file', path: '/x.png' })).toBe('classic')
    expect(appIconSettingOf({ ...base, id: 'work' }, { kind: 'none', base: 'blue' })).toBe(
      'classic'
    )
  })
})

describe('AppIconSetting', () => {
  it("is upstream's selector on other platforms, and when the profile calls fail", async () => {
    h.platform = 'win32'
    show('classic')
    expect(screen.getByRole('button', { name: 'Next icon' })).toBeTruthy()
    expect(getOwnProfile).not.toHaveBeenCalled()
    cleanup()
    h.platform = 'darwin'
    getOwnProfile.mockRejectedValueOnce(new Error('no profiles'))
    show('classic')
    await waitFor(() => expect(getOwnProfile).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Next icon' })).toBeTruthy()
  })

  it('adds a badge to the default app: the kept icon, with Classic as the setting', async () => {
    const onChange = show('watercolor')
    await screen.findByRole('radio', { name: 'Watercolor' })
    expect(checked('Watercolor')).toBe('true')
    expect(checked('No badge')).toBe('true')
    const apply = screen.getByRole('button', { name: 'Apply icon' })
    expect(apply).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('radio', { name: 'Badge character' }))
    await waitFor(() =>
      expect(ownIconPreview).toHaveBeenLastCalledWith({
        kind: 'badge',
        text: 'D',
        style: 'ref-match',
        base: 'watercolor'
      })
    )
    // The choice is locked while Apply runs.
    let done: (reply: unknown) => void = () => {}
    setOwnIcon.mockReturnValueOnce(new Promise((resolve) => (done = resolve)))
    fireEvent.click(apply)
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Blue' }).closest('fieldset')?.disabled).toBe(true)
    )
    // It stays locked until the saved icon is read again.
    let read: (profile: OwnAppProfile) => void = () => {}
    getOwnProfile.mockReturnValueOnce(new Promise((resolve) => (read = resolve)))
    done({ ok: true, result: {} })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('classic'))
    expect(setOwnIcon).toHaveBeenCalledWith(
      { kind: 'badge', text: 'D', style: 'ref-match', base: 'watercolor' },
      'classic'
    )
    await waitFor(() => expect(getOwnProfile).toHaveBeenCalledTimes(2))
    const fieldset = () => screen.getByRole('radio', { name: 'Blue' }).closest('fieldset')
    expect(fieldset()?.disabled).toBe(true)
    read({ ...base, icon: { kind: 'badge', text: 'D', style: 'ref-match', base: 'watercolor' } })
    await waitFor(() => expect(fieldset()?.disabled).toBe(false))
    expect(checked('Watercolor')).toBe('true')
  })

  it('takes the badge off the default app at once: the built-in setting again, as upstream has it', async () => {
    own = { ...base, icon: { kind: 'badge', text: 'D', style: 'ref-match' } }
    const onChange = show('classic')
    await screen.findByRole('radio', { name: 'Blue' })
    // A badge on another base waits for Apply.
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(setOwnIcon).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: 'No badge' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('blue'))
    expect(setOwnIcon).toHaveBeenCalledWith({ kind: 'none', base: 'blue' }, 'blue')
  })

  it('applies a built-in base with no badge at once: the setting alone without a kept icon', async () => {
    const onChange = show('classic')
    await screen.findByRole('radio', { name: 'Blue' })
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(onChange).toHaveBeenCalledWith('blue')
    expect(setOwnIcon).not.toHaveBeenCalled()
    cleanup()
    // A profile app keeps its icon: the CLI sets it at once.
    own = { ...base, id: 'work', name: 'Work', icon: { kind: 'none', base: 'classic' } }
    show('classic')
    await screen.findByRole('radio', { name: 'Watercolor' })
    fireEvent.click(screen.getByRole('radio', { name: 'Watercolor' }))
    await waitFor(() =>
      expect(setOwnIcon).toHaveBeenCalledWith({ kind: 'none', base: 'watercolor' }, 'classic')
    )
    // A new badge starts from the first letter of the app name.
    const badge = screen.getByRole('radio', { name: 'Badge character' })
    await waitFor(() => expect(badge.closest('fieldset')?.disabled).toBe(false))
    fireEvent.click(badge)
    await waitFor(() =>
      expect(screen.getByLabelText('Badge character')).toHaveProperty('value', 'W')
    )
  })

  it('changes the icon of a profile app with an upload; a CLI error shows and saves nothing', async () => {
    own = { ...base, id: 'work', icon: { kind: 'badge', text: 'W', style: 'ref-match' } }
    setOwnIcon.mockResolvedValueOnce({ ok: false, error: { message: 'AppKit failed' } })
    const onChange = show('classic')
    await screen.findByRole('radio', { name: 'Upload…' })
    expect(screen.getByLabelText('Badge character')).toHaveProperty('value', 'W')
    fireEvent.click(screen.getByRole('radio', { name: 'Upload…' }))
    await screen.findByText('base.png')
    expect(chooseOwnIconFile).toHaveBeenCalledWith('file')
    fireEvent.click(screen.getByRole('button', { name: 'Apply icon' }))
    expect((await screen.findByRole('alert')).textContent).toBe('AppKit failed')
    expect(setOwnIcon).toHaveBeenCalledWith(
      { kind: 'badge', text: 'W', style: 'ref-match', base: '/Users/me/base.png' },
      'classic'
    )
    expect(onChange).not.toHaveBeenCalled()
    // Reset goes back to the saved icon.
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.queryByText('base.png')).toBeNull()
  })
})
