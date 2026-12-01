import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotsDbWorkerClient, botsDbRolledBack } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import type { BotsDbWorkerRequest } from '../db-worker/bots-db-worker-protocol'
import { importBotMoveRowsOnce, type BotMoveTargetState } from './bot-move-target'
import type { BotMoveItemRows } from './bot-move-rows'

const STATE: BotMoveTargetState = {
  moveId: 'm',
  botId: 'new',
  sourceDevice: 'd',
  oldBotId: 'old',
  oldBotName: 'old (old)',
  sourceName: 'host-a'
}
const REKEY = { ids: { old: 'new' }, fallbackChatId: 'chat' }

function rows(extra: Record<string, unknown> = {}): BotMoveItemRows {
  return {
    items: [
      {
        uid: 'a',
        number: 1,
        owner_bot_id: 'old',
        chat_id: 'c',
        source: '{}',
        title: 't',
        status: 'planned',
        version: 1,
        last_event_id: 0,
        last_activity_at: 1,
        created_at: 1,
        updated_at: 1,
        ...extra
      }
    ],
    links: [],
    events: []
  }
}

let folder: string
let client: BotsDbWorkerClient

afterEach(() => {
  client.dispose()
  closeBotsDbStores()
  rmSync(folder, { recursive: true, force: true })
})

/** The real stores behind the worker boundary; `lose` drops the answer to a write that landed. */
function worker() {
  folder = mkdtempSync(join(tmpdir(), 'bot-move-rows-worker-'))
  const control = { lose: false }
  const transport = inProcessWorker((request: BotsDbWorkerRequest) => {
    const answer = handleBotsDbRequest(request)
    return control.lose && request.store === 'items' && request.op === 'importMoveRows'
      ? new Promise(() => {})
      : answer
  })
  client = new BotsDbWorkerClient(transport.factory, 300)
  const itemsPath = join(folder, 'bot-items.sqlite')
  return {
    control,
    items: client.items(itemsPath),
    work: client.work(join(folder, 'bot-work.sqlite')),
    movedItems: () => {
      const db = new SyncDatabase(itemsPath)
      try {
        return Number(
          db.prepare("SELECT COUNT(*) AS n FROM items WHERE owner_bot_id = 'new'").get()?.n
        )
      } finally {
        db.close()
      }
    }
  }
}

async function importOnce(w: ReturnType<typeof worker>, itemRows: BotMoveItemRows) {
  let saved = STATE
  const error = await importBotMoveRowsOnce({
    state: STATE,
    writeState: async (next) => {
      saved = next
    },
    importWork: () => w.work.importMoveRows([], REKEY),
    importItems: () => w.items.importMoveRows(itemRows, REKEY),
    dropWork: () => w.work.dropMoveRows('new'),
    rolledBack: botsDbRolledBack
  }).then(
    () => null,
    (caught: unknown) => caught
  )
  return { error, importing: saved.importing === true }
}

describe('a move’s row import through the bots DB worker', () => {
  it('keeps its mark when the worker’s answer is lost after the items landed', async () => {
    const w = worker()
    w.control.lose = true
    const outcome = await importOnce(w, rows())
    expect(outcome.error).not.toBeNull()
    expect(botsDbRolledBack(outcome.error)).toBe(false)
    expect(outcome.importing).toBe(true)
    // The write did land: repeating the import would have doubled it.
    expect(w.movedItems()).toBe(1)
  })

  it('takes its mark back when the worker answers with a refusal that rolled back', async () => {
    const w = worker()
    const outcome = await importOnce(w, rows({ from_a_newer_orca: 1 }))
    expect(botsDbRolledBack(outcome.error)).toBe(true)
    expect(outcome.importing).toBe(false)
    expect(w.movedItems()).toBe(0)
  })
})
