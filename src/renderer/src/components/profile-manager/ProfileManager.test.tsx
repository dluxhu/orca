// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AppProfileRow,
  AppProfilesState
} from '../../../../shared/app-profiles/app-profile-rules'
import { ICON_STYLES } from '../../../../shared/icon-badger/badger'
import { PROFILE_STATE_POLL_MS, ProfileManager } from './ProfileManager'

const row = (id: string, name: string, state: AppProfileRow['state'], port: number) => ({
  id,
  name,
  appPath: id === 'default' ? '/Applications/Orca.app' : `/apps/${name}.app`,
  userDataPath: `/data/${id}`,
  port,
  state,
  startAtLogin: id === 'work'
})

let appState: AppProfilesState
const getState = vi.fn()
const change = vi.fn()
const open = vi.fn()
const showInFinder = vi.fn()
const iconPreview = vi.fn()
const chooseIconFile = vi.fn()
let startNew: (() => void) | null = null
const onStartNew = (callback: () => void) => {
  startNew = callback
  return () => {
    startNew = null
  }
}

beforeEach(() => {
  appState = {
    rows: [
      row('default', 'Default', 'running', 6768),
      row('work', 'Orca - Work', 'background', 6800),
      row('home', 'Orca - Home', 'stopped', 6832)
    ],
    currentId: 'default',
    keptIds: ['client']
  }
  getState.mockReset().mockImplementation(async () => appState)
  change.mockReset().mockResolvedValue({ ok: true, result: {} })
  open.mockReset().mockResolvedValue({ ok: true, result: {} })
  showInFinder.mockReset().mockResolvedValue({ ok: true, result: {} })
  iconPreview.mockReset().mockResolvedValue({ ok: true, result: { png: 'UE5H' } })
  chooseIconFile.mockReset().mockResolvedValue('/Users/me/logo.svg')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      appProfiles: {
        getState,
        change,
        open,
        showInFinder,
        iconPreview,
        chooseIconFile,
        onStartNew
      }
    }
  })
})

afterEach(() => {
  window.location.hash = ''
  cleanup()
  vi.useRealTimers()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
const field = (label: string): HTMLInputElement => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string): void => {
  fireEvent.change(field(label), { target: { value } })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
const rowOf = (name: string): HTMLElement => screen.getByText(name).closest('li') as HTMLElement
/** Opens the "…" menu of a row. Radix opens it on pointerdown. */
const openMore = (name: string): void => {
  fireEvent.pointerDown(screen.getByRole('button', { name: `More actions for ${name}` }), {
    button: 0,
    ctrlKey: false
  })
}

const editWork = async (): Promise<void> => {
  await screen.findByText('Orca - Work')
  fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
}

/** Clicks "New profile" after the list loads: the dialog defaults need it. */
const clickNew = async (): Promise<void> => {
  await screen.findByText('Orca - Work')
  fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
}

describe('ProfileManager', () => {
  it('offers New profile only after the list loads, so the defaults miss no profile', async () => {
    let loaded: (state: AppProfilesState) => void = () => {}
    getState.mockReturnValueOnce(new Promise((resolve) => (loaded = resolve)))
    render(<ProfileManager />)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
    const button = screen.getByRole('button', { name: 'New profile' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await act(async () => loaded(appState))
    expect(button.disabled).toBe(false)
  })

  it("shows each app's own Dock icon from the main process", async () => {
    appState = { ...appState, icons: { default: 'data:image/png;base64,T1JDQQ==' } }
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    expect(rowOf('Orca').querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,T1JDQQ=='
    )
    // A row without an icon keeps the space, so the names line up.
    expect(rowOf('Orca - Work').querySelector('img')).toBeNull()
  })

  it('offers every badge style, and shows the preview on a light and a dark Dock and menu bar', async () => {
    appState = { ...appState, icons: { default: 'data:image/png;base64,T1JDQQ==' } }
    iconPreview.mockResolvedValue({ ok: true, result: { png: 'UE5H', menuBarPng: 'TUVOVQ==' } })
    render(<ProfileManager />)
    await clickNew()
    const styles = within(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
      document.querySelector('[aria-labelledby="profile-icon-style"]') as HTMLElement
    ).getAllByRole('radio')
    expect(styles).toHaveLength(ICON_STYLES.length)
    await screen.findByAltText('Preview of the icon')
    const aside = screen.getByRole('complementary', { name: 'Preview' })
    expect(aside.querySelectorAll('img[src="data:image/png;base64,UE5H"]')).toHaveLength(2)
    // No small icon of the default app next to the preview.
    expect(aside.querySelectorAll('img[src="data:image/png;base64,T1JDQQ=="]')).toHaveLength(0)
    const templates = aside.querySelectorAll('img[src="data:image/png;base64,TUVOVQ=="]')
    expect(screen.getByAltText('Preview of the menu-bar icon')).toBe(templates[0])
    // Black on the light menu bar, white on the dark one.
    expect([...templates].map((img) => img.classList.contains('invert'))).toEqual([false, true])
  })

  it('lists every app with its state; Open opens it', async () => {
    render(<ProfileManager />)
    expect(await screen.findByText('Background')).toBeTruthy()
    // The plain app shows its app name and a "Default" pill.
    expect(within(rowOf('Orca')).getByText('Default · this app')).toBeTruthy()
    expect(within(rowOf('Orca')).getByText('/Applications/Orca.app')).toBeTruthy()
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Open' }))
    expect(open).toHaveBeenCalledWith('work')
    // The default app has no Edit.
    expect(within(rowOf('Orca')).queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getByRole('heading', { name: 'Command line' })).toBeTruthy()
  })

  it('shows Open and Background in green with a dot, and Off muted with a ring', async () => {
    render(<ProfileManager />)
    await screen.findByText('Background')
    // The open profile's button says Show, so its row's only "Open" is the state.
    const running = within(rowOf('Orca')).getByText('Open')
    const background = screen.getByText('Background')
    const stopped = screen.getByText('Off')
    for (const label of [running, background]) {
      expect(label.className).toContain('dark:text-[#86efac]')
      expect(label.className).toContain('text-green-700')
      expect(within(label).getByTestId('profile-status-dot').className).toContain('bg-[#22c55e]')
    }
    expect(stopped.className).toContain('text-muted-foreground')
    expect(within(stopped).getByTestId('profile-status-dot').className).toContain('border')
    expect(within(stopped).getByTestId('profile-status-dot').className).not.toContain('bg-')
  })

  it('reads the states again at the poll interval while the window shows, and not while it hides', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    render(<ProfileManager />)
    await act(async () => {})
    expect(getState).toHaveBeenCalledTimes(1)
    appState = { ...appState, rows: [{ ...appState.rows[0] }, { ...appState.rows[2] }] }
    appState.rows[1].state = 'running'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROFILE_STATE_POLL_MS)
    })
    expect(getState).toHaveBeenCalledTimes(2)
    expect(within(rowOf('Orca - Home')).getByText('Open')).toBeTruthy()
    visibility.mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(PROFILE_STATE_POLL_MS * 3)
    })
    expect(getState).toHaveBeenCalledTimes(2)
    visibility.mockRestore()
  })

  it('makes the id from the name until the user edits the id, then creates the profile', async () => {
    render(<ProfileManager />)
    await clickNew()
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    // A modal dialog: the list behind it is out of the accessibility tree.
    expect(screen.queryByRole('heading', { name: 'Your profiles' })).toBeNull()
    expect(within(dialog).getByText(/Orca makes a new Mac app for this profile/)).toBeTruthy()
    expect(field('App name').value).toBe('Orca - New Profile')
    expect(field('Profile id').value).toBe('new-profile')
    expect(field('Server port').value).toBe('6864')
    type('App name', 'Orca - Client X')
    expect(field('Profile id').value).toBe('client-x')
    type('Profile id', 'client')
    expect(screen.getByText(/A data folder for "client" exists/)).toBeTruthy()
    type('App name', 'Orca - Customer')
    expect(field('Profile id').value).toBe('client')
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({
        kind: 'create',
        name: 'Orca - Customer',
        id: 'client',
        port: 6864,
        copySettings: false,
        // The badge follows the name.
        icon: { kind: 'badge', text: 'C', color: '#16a34a', style: 'ref-match' }
      })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('offers the first unused badge when the letter of the name is taken, shows the preview from the main process and creates with it', async () => {
    appState.rows[1] = {
      ...appState.rows[1],
      icon: { kind: 'badge', text: 'N', style: 'ref-match' }
    }
    render(<ProfileManager />)
    await clickNew()
    expect(field('Badge character').value).toBe('2')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
    const preview = (await screen.findByAltText('Preview of the icon')) as HTMLImageElement
    expect(preview.src).toBe('data:image/png;base64,UE5H')
    expect(iconPreview).toHaveBeenLastCalledWith(
      { kind: 'badge', text: '2', color: '#dc2626', style: 'ref-match' },
      undefined
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Page curl, bigger' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Badge image' }))
    // No image yet: no preview and no create.
    expect(
      (screen.getByRole('button', { name: 'Create profile' }) as HTMLButtonElement).disabled
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Choose a badge image…' }))
    expect(await screen.findByText('logo.svg')).toBeTruthy()
    expect(chooseIconFile).toHaveBeenCalledWith('image')
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'create',
          icon: { kind: 'image', path: '/Users/me/logo.svg', style: 'ref-match-bigger' }
        })
      )
    )
  })

  it('shows the CLI error of a preview', async () => {
    iconPreview.mockResolvedValue({
      ok: false,
      error: { message: 'A badge has one visible character' }
    })
    render(<ProfileManager />)
    await clickNew()
    expect((await screen.findByRole('alert')).textContent).toContain('one visible character')
  })

  it("keeps the row's own badge in an edit: a rename sends no set-icon", async () => {
    appState.rows[1] = {
      ...appState.rows[1],
      icon: { kind: 'badge', text: 'W', style: 'ref-match' }
    }
    render(<ProfileManager />)
    await editWork()
    expect(field('Badge character').value).toBe('W')
    type('App name', 'Orca - Job')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    expect(change.mock.calls).toEqual([[{ kind: 'rename', id: 'work', name: 'Orca - Job' }]])
  })

  it("offers the profile's own badge again in an edit: it is not taken", async () => {
    appState.rows[1] = {
      ...appState.rows[1],
      icon: { kind: 'badge', text: '2', style: 'ref-match' }
    }
    render(<ProfileManager />)
    await editWork()
    fireEvent.click(screen.getByRole('radio', { name: 'Badge image' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Badge character' }))
    expect(field('Badge character').value).toBe('2')
  })

  it.each([
    [{ kind: 'image', style: 'ref-match-bigger' }, 'Badge image', 'profile-icon-badge.png'],
    [{ kind: 'file' }, 'No badge', 'profile-icon.icns']
  ] as const)('starts an edit from the saved %o icon', async (icon, mode, file) => {
    appState.rows[1] = { ...appState.rows[1], icon }
    render(<ProfileManager />)
    await editWork()
    expect(screen.getByRole('radio', { name: mode }).getAttribute('aria-checked')).toBe('true')
    // An uploaded icon is the base: Upload is on, and the kept copy has no file name to show.
    expect(screen.getByText(icon.kind === 'file' ? 'The uploaded image' : file)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Upload…' }).getAttribute('aria-checked')).toBe(
      icon.kind === 'file' ? 'true' : 'false'
    )
    const path = `/data/work/${file}`
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        icon.kind === 'image'
          ? { kind: 'image', path, style: 'ref-match-bigger' }
          : { kind: 'file', path },
        'work'
      )
    )
    // Work's server runs, so its port is read-only; a rename is the one change.
    type('App name', 'Orca - Job')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    expect(change.mock.calls).toEqual([[{ kind: 'rename', id: 'work', name: 'Orca - Job' }]])
  })

  it('starts an edit from a saved base: a built-in id, or the kept upload with its badge', async () => {
    appState.rows[1] = { ...appState.rows[1], icon: { kind: 'none', base: 'watercolor' } }
    appState.rows[2] = {
      ...appState.rows[2],
      icon: { kind: 'badge', text: 'H', style: 'ref-match', base: 'custom' }
    }
    render(<ProfileManager />)
    await editWork()
    expect(screen.getByRole('radio', { name: 'Watercolor' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    expect(screen.getByRole('radio', { name: 'No badge' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith({ kind: 'none', base: 'watercolor' }, 'work')
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(rowOf('Orca - Home')).getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('radio', { name: 'Upload…' }).getAttribute('aria-checked')).toBe('true')
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: 'H', style: 'ref-match', base: '/data/home/profile-icon-base.png' },
        'home'
      )
    )
  })

  it('sends no set-icon when an edit keeps the icon', async () => {
    render(<ProfileManager />)
    await editWork()
    // Work's server runs, so its port is read-only; a rename is the one change.
    type('App name', 'Orca - Job')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    expect(change.mock.calls).toEqual([[{ kind: 'rename', id: 'work', name: 'Orca - Job' }]])
  })

  it('sends a new icon of an edit as set-icon, with the own badge free for the preview', async () => {
    appState.rows[1] = {
      ...appState.rows[1],
      icon: { kind: 'badge', text: '2', style: 'ref-match' }
    }
    render(<ProfileManager />)
    await editWork()
    expect(field('Badge character').value).toBe('2')
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: '2', style: 'ref-match' },
        'work'
      )
    )
    type('Badge character', 'W')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    // A saved icon without a colour gives no color key.
    expect(change.mock.calls[0][0]).toStrictEqual({
      kind: 'set-icon',
      id: 'work',
      icon: { kind: 'badge', text: 'W', style: 'ref-match' }
    })
  })

  it('starts with the colour of the name, and creates with another swatch colour', async () => {
    render(<ProfileManager />)
    await clickNew()
    const colors = screen.getByRole('group', { name: 'Character color' })
    expect(within(colors).getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    fireEvent.click(within(colors).getByRole('button', { name: 'Blue' }))
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: 'N', style: 'ref-match', color: '#2563eb' },
        undefined
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'create',
          icon: { kind: 'badge', text: 'N', style: 'ref-match', color: '#2563eb' }
        })
      )
    )
  })

  it('makes the badge of a new profile follow the typed name until the icon changes', async () => {
    render(<ProfileManager />)
    await clickNew()
    expect(field('Badge character').value).toBe('N')
    type('App name', 'Orca - Zeta')
    expect(field('Badge character').value).toBe('Z')
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: 'Z', color: '#9333ea', style: 'ref-match' },
        undefined
      )
    )
    type('Badge character', 'Q')
    type('App name', 'Orca - Beta')
    expect(field('Badge character').value).toBe('Q')
  })

  /** Opens the New dialog under fake timers and waits for its first preview. */
  const newWithFakeTimers = async (): Promise<HTMLElement> => {
    vi.useFakeTimers()
    render(<ProfileManager />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(iconPreview).toHaveBeenCalledTimes(1)
    iconPreview.mockClear()
    return screen.getByRole('group', { name: 'Character color' })
  }
  const advance = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('makes one preview 300 ms after the last of a quick series of changes', async () => {
    const colors = await newWithFakeTimers()
    fireEvent.click(within(colors).getByRole('button', { name: 'Blue' }))
    await advance(200)
    fireEvent.click(within(colors).getByRole('button', { name: 'Green' }))
    await advance(299)
    expect(iconPreview).not.toHaveBeenCalled()
    await advance(1)
    expect(iconPreview.mock.calls).toEqual([
      [{ kind: 'badge', text: 'N', style: 'ref-match', color: '#16a34a' }, undefined]
    ])
  })

  it('starts no preview for a change inside the delay when Save follows', async () => {
    change.mockReturnValue(new Promise(() => {}))
    const colors = await newWithFakeTimers()
    fireEvent.click(within(colors).getByRole('button', { name: 'Blue' }))
    await advance(100)
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    await advance(1000)
    expect(change).toHaveBeenCalledTimes(1)
    expect(iconPreview).not.toHaveBeenCalled()
  })

  it('keeps the last preview while Save runs', async () => {
    change.mockReturnValue(new Promise(() => {}))
    await newWithFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Create profile' }))
    await advance(1000)
    expect(change).toHaveBeenCalledTimes(1)
    expect(screen.getAllByAltText('Preview of the icon')).toHaveLength(1)
    expect(iconPreview).not.toHaveBeenCalled()
  })

  it('never shows a late reply over the preview of a newer choice', async () => {
    let late: (reply: unknown) => void = () => {}
    iconPreview
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValueOnce({ ok: true, result: { png: 'TkVX' } })
    render(<ProfileManager />)
    await clickNew()
    await waitFor(() => expect(iconPreview).toHaveBeenCalledTimes(1))
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Character color' })).getByRole('button', {
        name: 'Blue'
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
    const preview = (await screen.findByAltText('Preview of the icon')) as HTMLImageElement
    expect(preview.src).toBe('data:image/png;base64,TkVX')
    await act(async () => late({ ok: true, result: { png: 'T0xE' } }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
    expect((screen.getByAltText('Preview of the icon') as HTMLImageElement).src).toBe(
      'data:image/png;base64,TkVX'
    )
  })

  it('takes a custom character colour', async () => {
    render(<ProfileManager />)
    await clickNew()
    fireEvent.click(screen.getByRole('button', { name: 'Custom color' }))
    fireEvent.change(await screen.findByLabelText('Hex'), { target: { value: '#123456' } })
    expect(
      screen
        .getByRole('button', { name: 'Custom color', hidden: true })
        .getAttribute('aria-pressed')
    ).toBe('true')
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: 'N', style: 'ref-match', color: '#123456' },
        undefined
      )
    )
  })

  it('shows the saved character colour in an edit, and sends a new one as set-icon', async () => {
    appState.rows[1] = {
      ...appState.rows[1],
      icon: { kind: 'badge', text: '2', style: 'ref-match', color: '#dc2626' }
    }
    render(<ProfileManager />)
    await editWork()
    const colors = screen.getByRole('group', { name: 'Character color' })
    expect(within(colors).getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    await waitFor(() =>
      expect(iconPreview).toHaveBeenLastCalledWith(
        { kind: 'badge', text: '2', style: 'ref-match', color: '#dc2626' },
        'work'
      )
    )
    // The default swatch stores no colour: the icon has no color key.
    fireEvent.click(within(colors).getByRole('button', { name: 'Dark' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    expect(change.mock.calls[0][0]).toStrictEqual({
      kind: 'set-icon',
      id: 'work',
      icon: { kind: 'badge', text: '2', style: 'ref-match' }
    })
  })

  it('opens the New dialog when the window starts with #new, after the list loads', async () => {
    window.location.hash = '#new'
    render(<ProfileManager />)
    const dialog = await screen.findByRole('dialog', { name: 'New profile' })
    // The defaults come from the loaded list: the next free port.
    expect(within(dialog).getByLabelText<HTMLInputElement>('Server port').value).toBe('6864')
  })

  it('opens the New dialog on the Profiles > New profile… event of an open window', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => startNew?.())
    expect(await screen.findByRole('dialog', { name: 'New profile' })).toBeTruthy()
  })

  it('refuses a taken id before it calls the CLI', async () => {
    render(<ProfileManager />)
    await clickNew()
    type('Profile id', 'Work')
    expect(screen.getByRole('alert').textContent).toContain('exists')
    expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queried element has this type.
      (screen.getByRole('button', { name: 'Create profile' }) as HTMLButtonElement).disabled
    ).toBe(true)
  })

  it('sends only the changed fields of an edit, and shows a CLI error in the dialog', async () => {
    change.mockResolvedValueOnce({ ok: false, error: { message: '"Orca - Work" runs.' } })
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit Orca - Work' })
    type('App name', 'Orca - Job')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('"Orca - Work" runs.')).toBeTruthy()
    expect(change).toHaveBeenCalledTimes(1)
    expect(change).toHaveBeenCalledWith({ kind: 'rename', id: 'work', name: 'Orca - Job' })
  })

  it('shows the port that the running server listens on, and the saved port when it differs', async () => {
    // The app does not use the saved port: no saved-port hint for it.
    appState.rows[0] = { ...appState.rows[0], livePort: 6769 }
    appState.rows[1] = { ...appState.rows[1], livePort: 6768 }
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    const other =
      'Running on 6768 (saved port 6800). A server started with --port uses that port, not the saved port.'
    expect(within(rowOf('Orca')).getByText('Running on 6769')).toBeTruthy()
    expect(within(rowOf('Orca - Work')).getByText(other)).toBeTruthy()
    // A stopped profile shows its saved port.
    expect(within(rowOf('Orca - Home')).queryByText(/Running on/)).toBeNull()
    expect(within(rowOf('Orca - Home')).getByText('Port 6832')).toBeTruthy()
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
    // The field keeps the saved port; its note tells the live one.
    expect(field('Server port').value).toBe('6800')
    expect(document.getElementById('profile-field-port-help')?.textContent).toContain(other)
  })

  it('Edit sets Restart service at login next to the port, after the port change', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Home')
    fireEvent.click(within(rowOf('Orca - Home')).getByRole('button', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit Orca - Home' })
    const login = within(dialog).getByRole('checkbox', { name: 'Restart service at login' })
    expect(login.getAttribute('aria-checked')).toBe('false')
    type('Server port', '6864')
    fireEvent.click(login)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Change the port to 6864?' })).getByRole(
        'button',
        { name: 'Change port' }
      )
    )
    await waitFor(() =>
      expect(change.mock.calls).toEqual([
        [{ kind: 'set-port', id: 'home', port: 6864 }],
        [{ kind: 'start-at-login', id: 'home', enabled: true }]
      ])
    )
  })

  it('Edit asks before a port change, as Settings does', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Home')
    fireEvent.click(within(rowOf('Orca - Home')).getByRole('button', { name: 'Edit' }))
    type('Server port', '6864')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Change the port to 6864?',
      description: 'Paired servers will need to be re-paired.'
    })
    await waitFor(() =>
      expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' }))
    )
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(change).not.toHaveBeenCalled()
    // The Edit dialog stays, with the typed port.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Change the port to 6864?' })).toBeNull()
    )
    expect(screen.getByRole('dialog', { name: 'Edit Orca - Home' })).toBeTruthy()
    expect(field('Server port').value).toBe('6864')
  })

  it("Edit keeps the port read-only while the profile's server runs", async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
    expect(field('Server port').disabled).toBe(true)
    expect(document.getElementById('profile-field-port-help')?.textContent).toContain(
      "Stop this profile's server to change its port."
    )
  })

  it('reads the states at once when the window shows again', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    getState.mockClear()
    visibility.mockReturnValue('visible')
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(getState).toHaveBeenCalledTimes(1))
    visibility.mockRestore()
    expect(PROFILE_STATE_POLL_MS).toBe(2000)
  })

  it('draws the dialogs on an opaque surface, so the list does not show through', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('dialog', { name: 'Edit Orca - Work' }).className).toContain(
      'bg-popover'
    )
    cleanup()
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    openMore('Orca - Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove profile…' }))
    expect(screen.getByRole('dialog', { name: 'Remove Orca - Work?' }).className).toContain(
      'bg-popover'
    )
  })

  it('removes from the "…" menu, with "Keep data" on by default', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    openMore('Orca - Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove profile…' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove Orca - Work?' })
    // A modal dialog: the list behind it is out of the accessibility tree.
    expect(screen.queryByRole('heading', { name: 'Your profiles' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove profile' }))
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({ kind: 'remove', id: 'work', keepData: true })
    )
  })

  it('the "…" menu shows in Finder, changes Restart service at login and quits completely; the default has no Remove', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    openMore('Orca')
    const login = await screen.findByRole('menuitemcheckbox', { name: 'Restart service at login' })
    // Only the app's own Settings sets its login item: the menu shows it, disabled.
    const openAtLogin = screen.getByRole('menuitemcheckbox', {
      name: 'Open app at login (in its Settings)'
    })
    expect(openAtLogin.getAttribute('aria-disabled')).toBe('true')
    expect(login.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('menuitem', { name: 'Remove profile…' })).toBeNull()
    fireEvent.click(login)
    await waitFor(() =>
      expect(change).toHaveBeenCalledWith({ kind: 'start-at-login', id: 'default', enabled: true })
    )
    // Work runs in the background: its menu quits it completely; so does the default app's.
    openMore('Orca - Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Quit Completely...' }))
    await waitFor(() => expect(change).toHaveBeenCalledWith({ kind: 'stop', id: 'work' }))
    openMore('Orca')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Quit Completely...' }))
    await waitFor(() => expect(change).toHaveBeenCalledWith({ kind: 'stop', id: 'default' }))
    openMore('Orca - Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show in Finder' }))
    expect(showInFinder).toHaveBeenCalledWith('work')
  })

  it('offers "Copy settings" only in an app that has settings, not in the Profile Manager app', async () => {
    render(<ProfileManager />)
    await clickNew()
    expect(screen.getByLabelText('Copy settings from this app')).toBeTruthy()
    cleanup()
    appState = { ...appState, currentId: null }
    render(<ProfileManager />)
    // The state is loaded before the form opens.
    expect(await screen.findByText('Background')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New profile' }))
    expect(screen.queryByLabelText('Copy settings from this app')).toBeNull()
    expect(screen.queryByText('Default · this app')).toBeNull()
    expect(screen.getByText('Default')).toBeTruthy()
  })

  it('says Show for an open profile and Open for the others, with no service buttons', async () => {
    appState.rows[1] = { ...appState.rows[1], serviceRuns: true }
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    fireEvent.click(within(rowOf('Orca')).getByRole('button', { name: 'Show' }))
    expect(open).toHaveBeenCalledWith('default')
    expect(within(rowOf('Orca - Work')).getByRole('button', { name: 'Open' })).toBeTruthy()
    expect(within(rowOf('Orca - Home')).getByRole('button', { name: 'Open' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /background service/ })).toBeNull()
  })

  it('reads one list at a time: a read that does not return blocks the poll and focus', async () => {
    vi.useFakeTimers()
    getState.mockReset().mockReturnValue(new Promise(() => {}))
    render(<ProfileManager />)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(PROFILE_STATE_POLL_MS * 2)
    })
    expect(getState).toHaveBeenCalledTimes(1)
  })

  it('a read during a read gives one more read after it, so the newest list wins', async () => {
    let first: (state: AppProfilesState) => void = () => {}
    getState.mockReset().mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
    const newer = { ...appState, rows: [appState.rows[0]] }
    getState.mockResolvedValueOnce(newer)
    render(<ProfileManager />)
    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(getState).toHaveBeenCalledTimes(1)
    await act(async () => first(appState))
    await waitFor(() => expect(getState).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('Orca - Work')).toBeNull())
  })

  it('shows a failed read in the alert', async () => {
    getState.mockReset().mockRejectedValue(new Error('The profiles folder is gone.'))
    render(<ProfileManager />)
    expect((await screen.findByRole('alert')).textContent).toBe('The profiles folder is gone.')
  })

  it('stops the poll and the listeners when it unmounts', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { unmount } = render(<ProfileManager />)
    await act(async () => {})
    expect(startNew).not.toBeNull()
    unmount()
    getState.mockClear()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(PROFILE_STATE_POLL_MS * 2)
    })
    expect(getState).not.toHaveBeenCalled()
    expect(startNew).toBeNull()
    visibility.mockRestore()
  })

  it('New profile… waits while Edit is open, and keeps the typed input', async () => {
    render(<ProfileManager />)
    await screen.findByText('Orca - Work')
    fireEvent.click(within(rowOf('Orca - Work')).getByRole('button', { name: 'Edit' }))
    type('App name', 'Orca - Job')
    act(() => startNew?.())
    expect(screen.getByRole('dialog', { name: 'Edit Orca - Work' })).toBeTruthy()
    expect(field('App name').value).toBe('Orca - Job')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('dialog', { name: 'New profile' })).toBeTruthy()
  })

  it('New profile… while the New dialog shows changes nothing, also after Cancel', async () => {
    render(<ProfileManager />)
    await clickNew()
    type('App name', 'Orca - Mine')
    act(() => startNew?.())
    expect(field('App name').value).toBe('Orca - Mine')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
