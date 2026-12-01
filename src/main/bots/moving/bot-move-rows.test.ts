import { describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { migrateBotItems } from '../bot-items-schema'
import { exportBotItemRows, importBotItemRows } from './bot-move-rows'

function itemsDb(): SyncDatabase {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  return db
}

function addItem(
  db: SyncDatabase,
  item: { uid: string; number: number; owner: string; chat: string; madeBy?: string }
): void {
  const event = (kind: string, actor: Record<string, unknown>, action?: number) =>
    Number(
      db
        .prepare(
          `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
           VALUES (?, ?, ?, ?, 'owed', ?, 1)`
        )
        .run(
          item.uid,
          kind,
          JSON.stringify(actor),
          JSON.stringify({ chat: item.chat }),
          action ?? 0
        ).lastInsertRowid
    )
  const first = event('created', { kind: 'bot', botId: item.owner })
  db.prepare('UPDATE item_events SET action = ? WHERE id = ?').run(first, first)
  const second = event('commented', { kind: 'owner' }, first)
  db.prepare(
    `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title, status, version,
       last_event_id, last_activity_at, created_at, updated_at, question_event)
     VALUES (?, ?, ?, ?, '{}', ?, 't', 'needs_you', 1, ?, 1, 1, 1, ?)`
  ).run(
    item.uid,
    item.number,
    item.owner,
    item.chat,
    item.madeBy ? JSON.stringify({ botId: item.madeBy, chatId: 'x' }) : null,
    second,
    second
  )
  db.prepare(
    `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'url', 'u', ?)`
  ).run(item.uid, second)
}

describe('moving a bot’s items', () => {
  it('re-keys only the bot’s own ids, renumbers, and keeps event references pointing right', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'home-old', madeBy: 'other-bot' })
    addItem(source, { uid: 'b', number: 2, owner: 'old', chat: 'gone-chat' })
    addItem(source, { uid: 'c', number: 3, owner: 'other-bot', chat: 'z' })
    const rows = exportBotItemRows(source, 'old')
    expect(rows.items.map((item) => item.uid)).toEqual(['a', 'b'])

    const target = itemsDb()
    addItem(target, { uid: 'x', number: 7, owner: 'someone', chat: 'y' })
    const numbers = importBotItemRows(target, rows, {
      ids: { old: 'new', 'home-old': 'home-new' },
      fallbackChatId: 'home-new'
    })
    expect(numbers).toEqual({ 1: 8, 2: 9 })
    const items = target
      .prepare("SELECT * FROM items WHERE owner_bot_id = 'new' ORDER BY number")
      .all()
    expect(items.map((item) => [item.uid, item.number, item.chat_id])).toEqual([
      ['a', 8, 'home-new'],
      ['b', 9, 'home-new']
    ])
    // Made by another bot: that bot stays named.
    expect(JSON.parse(String(items[0].made_by)).botId).toBe('other-bot')
    for (const item of items) {
      const question = target
        .prepare('SELECT * FROM item_events WHERE id = ?')
        .get(Number(item.question_event))
      expect(question?.item_uid).toBe(item.uid)
      expect(question?.kind).toBe('commented')
      expect(question?.mail).toBeNull()
      const created = target
        .prepare("SELECT * FROM item_events WHERE item_uid = ? AND kind = 'created'")
        .get(String(item.uid))
      expect(JSON.parse(String(created?.actor)).botId).toBe('new')
      expect(question?.action).toBe(created?.id)
      const link = target
        .prepare('SELECT * FROM item_links WHERE item_uid = ?')
        .get(String(item.uid))
      expect(link?.added_event).toBe(item.question_event)
    }
    expect(
      target.prepare("SELECT owner_bot_id FROM items WHERE uid = 'x'").get()?.owner_bot_id
    ).toBe('someone')
  })

  it('writes nothing when any row fails', () => {
    const source = itemsDb()
    addItem(source, { uid: 'a', number: 1, owner: 'old', chat: 'h' })
    addItem(source, { uid: 'b', number: 2, owner: 'old', chat: 'h' })
    const target = itemsDb()
    addItem(target, { uid: 'b', number: 1, owner: 'someone', chat: 'y' })
    const before = target.prepare('SELECT COUNT(*) AS n FROM item_events').get()?.n
    expect(() =>
      importBotItemRows(target, exportBotItemRows(source, 'old'), {
        ids: { old: 'new' },
        fallbackChatId: 'h'
      })
    ).toThrow()
    expect(
      target.prepare("SELECT COUNT(*) AS n FROM items WHERE owner_bot_id = 'new'").get()?.n
    ).toBe(0)
    expect(target.prepare('SELECT COUNT(*) AS n FROM item_events').get()?.n).toBe(before)
  })
})
