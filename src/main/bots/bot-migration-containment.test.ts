import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeBot } from './chats/bot-finished-chat-close.test-fixture'
import { importBotMigrationBundle } from './bot-migration-import'

const EXPORTED_AT = '2026-12-20T00:00:00.000Z'

const marker = JSON.stringify({
  bundleExportedAt: EXPORTED_AT,
  sourceBotName: 'Atlas',
  handoffDigest: null,
  handoffPosted: false,
  memoryPointerLine: null
})

function bundle(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    kind: 'orca-bot-migration',
    exportedAt: EXPORTED_AT,
    bot: { name: 'Atlas', agent: 'claude' },
    files: [{ path: 'skills/audit/SKILL.md', content: 'from the bundle', encoding: 'utf8' }],
    tools: [],
    automations: [],
    openItems: [],
    secretsRequired: [],
    exportWarnings: [],
    ...over
  }
}

// A re-import writes into a home that already exists, so its links are not the importer's own.
describe.skipIf(process.platform === 'win32')('bot import stays inside the bot home', () => {
  let root: string
  let home: string
  let outside: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-import-contained-'))
    home = join(root, 'bots', 'atlas')
    outside = join(root, 'outside')
    await mkdir(join(home, '.orca'), { recursive: true })
    await mkdir(outside)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const run = (raw: unknown) =>
    importBotMigrationBundle(
      {
        bots: {
          list: () => [{ ...makeBot(), id: 'bot_old', name: 'Atlas', folder: 'atlas' }],
          create: async () => {
            await mkdir(join(root, 'bots', 'atlas-2'), { recursive: true })
            return { ...makeBot(), id: 'bot_new', name: 'Atlas', folder: 'atlas-2' }
          },
          delete: async () => ({ deleted: true }),
          setAvatarImage: async () => makeBot()
        },
        botsRoot: () => join(root, 'bots'),
        createAutomation: async () => ({ id: 'auto' })
      },
      raw
    )
  const exists = (path: string) =>
    access(path).then(
      () => true,
      () => false
    )

  it.each([
    ['the file', 'skills/audit/SKILL.md', 'created.md'],
    ['its folder', 'skills/audit', 'created-folder']
  ])('skips a bundle file when %s is a link to a missing path outside', async (_, at, target) => {
    await writeFile(join(home, '.orca', 'migration-handoff.json'), marker)
    await mkdir(join(home, at, '..'), { recursive: true })
    await symlink(join(outside, target), join(home, at))

    const report = await run(bundle())

    expect(report.reimported).toBe(true)
    expect(report.skipped).toEqual([
      expect.objectContaining({ kind: 'file', name: 'skills/audit/SKILL.md' })
    ])
    expect(await exists(join(outside, target))).toBe(false)
  })

  it('neither trusts nor rewrites a migration marker that a link leads outside', async () => {
    const outsideMarker = join(outside, 'state.json')
    await writeFile(outsideMarker, marker)
    await symlink(outsideMarker, join(home, '.orca', 'migration-handoff.json'))

    const report = await run(bundle())

    expect(report.bot.id).toBe('bot_new')
    expect(report.reimported).toBeUndefined()
    expect(await readFile(outsideMarker, 'utf8')).toBe(marker)
    expect(await exists(join(home, 'skills'))).toBe(false)
  })

  it.each([
    'memory/migration-handoff.md',
    'memory/archive/migrated-home-chat.md',
    'MEMORY.md',
    'avatar.png',
    'AGENTS.md',
    'CLAUDE.md'
  ])('refuses a re-import before its first write when %s links outside', async (path) => {
    await mkdir(join(home, 'memory', 'archive'), { recursive: true })
    await symlink(join(outside, 'created.md'), join(home, path))
    await writeFile(
      join(home, '.orca', 'migration-handoff.json'),
      JSON.stringify({
        ...JSON.parse(marker),
        summaryPath: 'memory/migration-handoff.md',
        transcriptPath: 'memory/archive/migrated-home-chat.md'
      })
    )

    await expect(
      run(bundle({ handoff: { summary: 'What I know', homeChatTranscript: 'Hello' } }))
    ).rejects.toThrow(path)
    expect(await exists(join(outside, 'created.md'))).toBe(false)
    expect(await exists(join(home, 'skills'))).toBe(false)
  })
})
