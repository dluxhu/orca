// The move lets the paired server ask this computer (the old bot answers the new one's questions);
// Cancel puts back what the owner had chosen about that server before.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  getPairedServerAccess,
  setPairedServerAccess,
  type PairedServerAccessState
} from '../../runtime/orchestration/db/federation/paired-server-asks-store'

export type GrantedServerAccess = {
  serverKey: string
  /** Moves started before upstream's per-server switch recorded only this. */
  allowedBefore: boolean
  /** The owner's choice before the move: allowed, dismissed or none yet (null). */
  stateBefore?: PairedServerAccessState | null
  environmentId?: string
}

/** Allows the server and returns what to record for Cancel. */
export function allowServerForMove(
  db: OrchestrationDb,
  server: { serverKey: string; environmentId: string }
): GrantedServerAccess {
  const before = getPairedServerAccess(db, server.serverKey)
  setPairedServerAccess(db, { ...server, state: 'allowed' })
  return {
    serverKey: server.serverKey,
    allowedBefore: before?.state === 'allowed',
    stateBefore: before?.state ?? null,
    ...(before ? { environmentId: before.environmentId } : {})
  }
}

/** Puts back the owner's choice from before the move. */
export function restoreServerAfterMove(db: OrchestrationDb, granted: GrantedServerAccess): void {
  const before =
    granted.stateBefore === undefined
      ? granted.allowedBefore
        ? 'allowed'
        : null
      : granted.stateBefore
  if (before === 'allowed') {
    return
  }
  if (before === 'dismissed') {
    const environmentId =
      granted.environmentId ?? getPairedServerAccess(db, granted.serverKey)?.environmentId ?? ''
    setPairedServerAccess(db, { serverKey: granted.serverKey, environmentId, state: 'dismissed' })
    return
  }
  db.db.prepare('DELETE FROM paired_server_access WHERE server_key = ?').run(granted.serverKey)
}
