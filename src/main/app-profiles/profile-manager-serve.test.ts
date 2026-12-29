import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./app-profile-serve-start', () => ({
  DEFAULT_APP_ID: 'default',
  startProfileServe: vi.fn()
}))

import type { AppProfileRow } from '../../shared/app-profiles/app-profile-rules'
import { changeProfileServe } from './profile-manager-serve'

const rowOf = (id: string, userDataPath: string): AppProfileRow => ({
  id,
  name: `Orca - ${id}`,
  appPath: `/apps/${id}.app`,
  userDataPath,
  port: 6800,
  state: 'background',
  startAtLogin: false
})

const serving = (pid: number): string => {
  const data = mkdtempSync(join(tmpdir(), 'serve-change-'))
  writeFileSync(join(data, 'orca-runtime.json'), JSON.stringify({ pid }))
  return data
}

describe('changeProfileServe', () => {
  it("Quit Completely asks the app's serve for its Quit Completely...; Start starts the serve", async () => {
    const rows = [rowOf('work', serving(4242))]
    const quitCompletely = vi.fn(async () => {})
    const start = vi.fn()
    expect(
      await changeProfileServe({ kind: 'stop', id: 'work' }, rows, { quitCompletely })
    ).toMatchObject({ ok: true })
    expect(quitCompletely).toHaveBeenCalledWith('/apps/work.app')
    await changeProfileServe({ kind: 'start', id: 'work' }, rows, { start })
    expect(start).toHaveBeenCalledWith(rows[0], '/apps/work.app')
  })

  it("quits the default app's own serve, and leaves any other default serve alone", async () => {
    const data = serving(4242)
    const rows = [rowOf('default', data)]
    const quitCompletely = vi.fn(async () => {})
    // Another launch agent's serve (a bots server): no app serve marker.
    expect(
      await changeProfileServe({ kind: 'stop', id: 'default' }, rows, { quitCompletely })
    ).toMatchObject({ ok: false })
    writeFileSync(join(data, 'app-serve'), '999')
    expect(
      await changeProfileServe({ kind: 'stop', id: 'default' }, rows, { quitCompletely })
    ).toMatchObject({ ok: false })
    expect(quitCompletely).not.toHaveBeenCalled()
    writeFileSync(join(data, 'app-serve'), '4242')
    expect(
      await changeProfileServe({ kind: 'stop', id: 'default' }, rows, { quitCompletely })
    ).toMatchObject({ ok: true })
    expect(quitCompletely).toHaveBeenCalledWith('/apps/default.app')
  })

  it('refuses a profile without a running server, and an unknown one', async () => {
    const data = mkdtempSync(join(tmpdir(), 'serve-change-'))
    const quitCompletely = vi.fn(async () => {})
    const rows = [rowOf('work', data)]
    expect(
      await changeProfileServe({ kind: 'stop', id: 'work' }, rows, { quitCompletely })
    ).toMatchObject({ ok: false })
    expect(
      await changeProfileServe({ kind: 'stop', id: 'none' }, rows, { quitCompletely })
    ).toMatchObject({ ok: false })
    expect(quitCompletely).not.toHaveBeenCalled()
  })
})
