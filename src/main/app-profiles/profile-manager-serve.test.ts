import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./app-profile-serve-start', () => ({ startProfileServe: vi.fn() }))

import { KEEP_RUNNING_FILE } from '../../shared/app-profiles/app-profile-paths'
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

describe('changeProfileServe', () => {
  it('turns Keep running in the background on and off with the flag file', async () => {
    const data = mkdtempSync(join(tmpdir(), 'serve-change-'))
    const rows = [rowOf('work', data)]
    await changeProfileServe({ kind: 'keep-running', id: 'work', enabled: true }, rows)
    expect(existsSync(join(data, KEEP_RUNNING_FILE))).toBe(true)
    await changeProfileServe({ kind: 'keep-running', id: 'work', enabled: false }, rows)
    expect(existsSync(join(data, KEEP_RUNNING_FILE))).toBe(false)
  })

  it("Stop signals the serve of the runtime file; Start starts the profile's serve", async () => {
    const data = mkdtempSync(join(tmpdir(), 'serve-change-'))
    writeFileSync(join(data, 'orca-runtime.json'), JSON.stringify({ pid: 4242 }))
    const rows = [rowOf('work', data)]
    const kill = vi.fn()
    const start = vi.fn()
    expect(await changeProfileServe({ kind: 'stop', id: 'work' }, rows, { kill })).toMatchObject({
      ok: true
    })
    expect(kill).toHaveBeenCalledWith(4242)
    await changeProfileServe({ kind: 'start', id: 'work' }, rows, { start })
    expect(start).toHaveBeenCalledWith(rows[0], '/apps/work.app')
  })

  it('refuses the default app and a profile without a running server', async () => {
    const data = mkdtempSync(join(tmpdir(), 'serve-change-'))
    const kill = vi.fn()
    const rows = [rowOf('default', data), rowOf('work', data)]
    expect(await changeProfileServe({ kind: 'stop', id: 'default' }, rows, { kill })).toMatchObject(
      { ok: false }
    )
    expect(await changeProfileServe({ kind: 'stop', id: 'work' }, rows, { kill })).toMatchObject({
      ok: false
    })
    expect(kill).not.toHaveBeenCalled()
  })
})
