import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  getPairedServerAccess,
  setPairedServerAccess
} from '../../runtime/orchestration/db/federation/paired-server-asks-store'
import { allowServerForMove, restoreServerAfterMove } from './bot-move-server-access'

const SERVER = { serverKey: 'fingerprint_s', environmentId: 'env_s' }

describe('the paired server a move allows', () => {
  let dir: string
  let db: OrchestrationDb
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bot-move-access-'))
    db = new OrchestrationDb(join(dir, 'o.db'))
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is allowed during the move, and Cancel leaves no choice where there was none', () => {
    const granted = allowServerForMove(db, SERVER)
    expect(getPairedServerAccess(db, SERVER.serverKey)?.state).toBe('allowed')
    restoreServerAfterMove(db, granted)
    expect(getPairedServerAccess(db, SERVER.serverKey)).toBeNull()
  })

  it('goes back to dismissed, and an allowed server stays allowed', () => {
    setPairedServerAccess(db, { ...SERVER, environmentId: 'env_old', state: 'dismissed' })
    restoreServerAfterMove(db, allowServerForMove(db, SERVER))
    expect(getPairedServerAccess(db, SERVER.serverKey)).toEqual({
      state: 'dismissed',
      environmentId: 'env_old'
    })
    setPairedServerAccess(db, { ...SERVER, state: 'allowed' })
    restoreServerAfterMove(db, allowServerForMove(db, SERVER))
    expect(getPairedServerAccess(db, SERVER.serverKey)?.state).toBe('allowed')
  })
})
