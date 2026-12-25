// The basics with a key, and what each command says about a key: real files, with the runtime stood in for.
import { mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BOT_MIGRATION_BUNDLE_KIND,
  BOT_MIGRATION_SCHEMA_VERSION,
  type BotMigrationBundleV1
} from '../../shared/bots/bot-migration-bundle'
import { RuntimeClient } from '../runtime/client'
import { BOT_MIGRATION_WITH_FULL_HANDLERS } from './bot-migration-full'

const bundle: BotMigrationBundleV1 = {
  schemaVersion: BOT_MIGRATION_SCHEMA_VERSION,
  kind: BOT_MIGRATION_BUNDLE_KIND,
  exportedAt: '2026-12-09T12:00:00.000Z',
  bot: { name: 'Ranger', agent: 'claude', purpose: 'Watches releases.' },
  files: [{ path: 'SOUL.md', content: 'Watches releases.\n', encoding: 'utf8' }],
  tools: [],
  automations: [],
  openItems: [],
  secretsRequired: [],
  exportWarnings: []
}
const report = {
  dryRun: false,
  bot: { id: 'bot_1', name: 'Ran\u001b[2Jger', agent: 'claude', folder: 'ranger' },
  migrated: { files: 1, skills: [], memoryFiles: 0, tools: [], automations: [], items: [] },
  skipped: [],
  secretsRequired: [],
  warnings: []
}
const fullReport = {
  bot: { name: 'Ranger', agent: 'claude' },
  files: 1,
  chats: 1,
  openItems: 0,
  closedItems: 0,
  workRecords: 0,
  automations: [],
  signInAgain: [],
  leftOut: [],
  secretLines: []
}

let dir: string
let calls: { method: string; params: unknown }[]
let printed: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-cli-bot-key-'))
  calls = []
  printed = ''
  vi.spyOn(console, 'log').mockImplementation((text: string) => {
    printed += `${text}\n`
  })
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    printed += String(text)
    return true
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

async function orca(command: 'bot export' | 'bot import', flags: Record<string, string | true>) {
  const call = async (method: string, params: unknown) => {
    calls.push({ method, params })
    const answers: Record<string, unknown> = {
      'bots.export': { bundle },
      'bots.import': { report },
      'bots.export.full': { path: join(dir, 'all'), bytes: 1, key: null, report: fullReport }
    }
    return { ok: true, result: answers[method] }
  }
  await BOT_MIGRATION_WITH_FULL_HANDLERS[command]!({
    flags: new Map<string, string | boolean>(Object.entries(flags)),
    cwd: dir,
    client: Object.assign(new RuntimeClient(dir, undefined, null, null), { call }),
    json: false
  })
}
const mode = async (name: string) => (await stat(join(dir, name))).mode & 0o777

it('writes the basics as #73713 does, readable by the owner alone, or sealed under a key', async () => {
  await writeFile(join(dir, 'plain.json'), 'an older export', { mode: 0o644 })
  await orca('bot export', { bot: 'Ranger', out: 'plain.json' })
  expect(await readFile(join(dir, 'plain.json'), 'utf8')).toBe(
    `${JSON.stringify(bundle, null, 2)}\n`
  )
  await orca('bot export', { bot: 'Ranger', out: 'sealed', 'key-file': 'key' })
  const sealed = await readFile(join(dir, 'sealed'))
  const key = (await readFile(join(dir, 'key'), 'utf8')).trim()
  expect(sealed.includes('Watches releases')).toBe(false)
  expect(sealed.includes(key)).toBe(false)
  expect(printed).toContain(`Key: saved in ${join(dir, 'key')}`)
  expect(printed).not.toContain(key)
  if (process.platform !== 'win32') {
    expect([await mode('plain.json'), await mode('sealed'), await mode('key')]).toEqual([
      0o600, 0o600, 0o600
    ])
  }

  calls = []
  await orca('bot import', { file: 'plain.json' })
  await orca('bot import', { file: 'sealed', 'key-file': 'key', name: 'Two', 'dry-run': true })
  expect(calls).toEqual([
    { method: 'bots.import', params: { bundle } },
    { method: 'bots.import', params: { bundle, name: 'Two', dryRun: true } }
  ])
  // Names in a file someone edited can't drive the terminal.
  expect(printed).toContain('Ran [2Jger')
})

it('sends nothing for a wrong, missing or needless key, or a damaged file', async () => {
  await orca('bot export', { bot: 'Ranger', out: 'plain.json' })
  await orca('bot export', { bot: 'Ranger', out: 'sealed', 'key-file': 'key' })
  await writeFile(join(dir, 'wrong'), `${Buffer.alloc(32, 1).toString('base64url')}\n`)
  await writeFile(join(dir, 'odd'), 'not a key')
  calls = []
  const bytes = await readFile(join(dir, 'sealed'))
  for (const at of [9, 25, 40, bytes.length - 1]) {
    const changed = Buffer.from(bytes)
    changed[at]! ^= 1
    await writeFile(join(dir, `changed-${at}`), changed)
    await expect(orca('bot import', { file: `changed-${at}`, 'key-file': 'key' })).rejects.toThrow(
      'did not open'
    )
  }
  await writeFile(join(dir, 'cut'), bytes.subarray(0, 20))
  await expect(orca('bot import', { file: 'cut', 'key-file': 'key' })).rejects.toThrow(
    'did not open'
  )
  await writeFile(join(dir, 'huge'), bytes)
  await truncate(join(dir, 'huge'), 33 * 1024 * 1024)
  await expect(orca('bot import', { file: 'huge', 'key-file': 'key' })).rejects.toThrow(
    'over 32 MiB'
  )
  for (const key of ['wrong', 'odd']) {
    await expect(orca('bot import', { file: 'sealed', 'key-file': key })).rejects.toThrow(
      'the key is wrong'
    )
  }
  await expect(orca('bot import', { file: 'sealed' })).rejects.toThrow('it needs its key')
  await expect(orca('bot import', { file: 'plain.json', 'key-file': 'key' })).rejects.toThrow(
    'leave out --key-file'
  )
  await expect(orca('bot import', { file: 'typo', 'key-file': 'key' })).rejects.toThrow(
    "Can't read typo."
  )
  await writeFile(join(dir, 'open'), Buffer.from('ORCAMO1\0 and the rest'))
  await expect(orca('bot import', { file: 'open', 'key-file': 'key' })).rejects.toThrow(
    'opens without a key'
  )
  expect(calls).toEqual([])
})

it('keeps an earlier export and its key, and leaves no key file behind a refused one', async () => {
  await orca('bot export', { bot: 'Ranger', out: 'sealed', 'key-file': 'key' })
  const before = await readFile(join(dir, 'sealed'))
  await expect(
    orca('bot export', { bot: 'Ranger', out: 'other', 'key-file': 'key' })
  ).rejects.toThrow('already exists')
  await expect(
    orca('bot export', { bot: 'Ranger', out: 'sealed', 'key-file': 'key-2' })
  ).rejects.toThrow('already exists')
  const after = await readFile(join(dir, 'sealed'))
  expect(after.equals(before)).toBe(true)
  expect((await readdir(dir)).sort()).toEqual(['key', 'sealed'])
})

it('exports everything without a key and says once that anyone can read it', async () => {
  await orca('bot export', { bot: 'Ranger', out: 'all', full: true })
  expect(calls).toEqual([
    {
      method: 'bots.export.full',
      params: { bot: 'Ranger', path: join(dir, 'all'), encrypt: false }
    }
  ])
  expect(printed.match(/not encrypted/g)).toHaveLength(1)
  expect(printed).not.toContain('Key:')
})
