import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeBot } from './chats/bot-finished-chat-close.test-fixture'
import { importBotMigrationBundle } from './bot-migration-import'
import { changeBotToolServers, readBotToolServers } from './tools/bot-tools-file'

const file = (path: string, content: string) => ({ path, content, encoding: 'utf8' })
const bundle = {
  schemaVersion: 1,
  kind: 'orca-bot-migration',
  exportedAt: '2026-12-20T00:00:00.000Z',
  bot: {
    name: 'Atlas',
    agent: 'claude',
    lookAround: { on: true, focus: '', every: 'every-2h', weekdaysOnly: true }
  },
  files: [
    file('SOUL.md', 'first soul'),
    file('MEMORY.md', '- first memory\n'),
    file('memory/notes.md', 'first notes'),
    file('skills/audit/SKILL.md', 'first skill'),
    file('skills/flat/SKILL.md', 'first flat skill'),
    file('skills/last/SKILL.md', 'first last skill')
  ],
  tools: [
    { kind: 'http', name: 'docs', url: 'https://example.com/mcp', requiredHeaders: [] },
    { kind: 'http', name: 'search', url: 'https://example.com/search', requiredHeaders: [] }
  ],
  automations: [],
  openItems: [],
  handoff: { summary: 'first summary' },
  secretsRequired: [],
  exportWarnings: []
}

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-bot-reimport-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('keeps what the owner changed since the first import, and puts back a missing file', async () => {
  const home = join(root, 'atlas')
  const bots: Bot[] = []
  const update = vi.fn(async () => bots[0]!)
  const run = () =>
    importBotMigrationBundle(
      {
        bots: {
          list: () => bots,
          create: async () => {
            await mkdir(home, { recursive: true })
            bots.push({ ...makeBot(), id: 'bot_new', name: 'Atlas', folder: 'atlas' })
            return bots[0]!
          },
          update,
          delete: async () => ({ deleted: true }),
          setAvatarImage: async () => bots[0]!
        },
        botsRoot: () => root,
        createAutomation: async () => ({ id: 'auto' })
      },
      bundle
    )
  await run()
  expect(update).toHaveBeenCalledTimes(1)

  await writeFile(join(home, 'SOUL.md'), 'my soul')
  await writeFile(join(home, 'skills', 'audit', 'SKILL.md'), 'my skill')
  await writeFile(join(home, 'memory', 'migration-handoff.md'), 'my summary')
  await rm(join(home, 'memory', 'notes.md'))
  await rm(join(home, 'skills', 'last'), { recursive: true })
  await rm(join(home, 'skills', 'flat'), { recursive: true })
  await writeFile(join(home, 'skills', 'flat'), 'my file')
  await changeBotToolServers(home, () => [{ name: 'docs', url: 'https://example.com/mine' }])

  const report = await run()
  expect(report.reimported).toBe(true)
  const read = (path: string) => readFile(join(home, ...path.split('/')), 'utf8')
  expect(await read('SOUL.md')).toBe('my soul')
  expect(await read('skills/audit/SKILL.md')).toBe('my skill')
  expect(await read('memory/migration-handoff.md')).toBe('my summary')
  expect(await read('memory/notes.md')).toBe('first notes')
  expect(await read('skills/flat')).toBe('my file')
  expect(await read('skills/last/SKILL.md')).toBe('first last skill')
  expect(await readBotToolServers(home)).toEqual([
    { name: 'docs', url: 'https://example.com/mine' }
  ])
  // Look Around too: the owner may have turned it on.
  expect(update).toHaveBeenCalledTimes(1)
  expect(report.skipped.map((entry) => entry.name)).toEqual([
    'SOUL.md',
    'skills/audit/SKILL.md',
    'skills/flat/SKILL.md'
  ])

  // A file, or a link to one, where whole folders were: they stay, and the import still finishes.
  await rm(join(home, 'memory'), { recursive: true })
  await writeFile(join(home, 'memory'), 'my note')
  if (process.platform !== 'win32') {
    await rm(join(home, 'skills', 'last'), { recursive: true })
    await symlink(join(home, 'SOUL.md'), join(home, 'skills', 'last'))
  }
  expect((await run()).reimported).toBe(true)
  expect(await read('memory')).toBe('my note')
  expect(await read('SOUL.md')).toBe('my soul')
})
