import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { asRuntime, makeBot } from './chats/bot-finished-chat-close.test-fixture'
import { localBotHomeFilesystem, writeBotHome } from './workspaces/bot-home'
import type { BotItemBotActor } from './items/bot-items-input'
import { BotItemsStore } from './items/bot-items-store'
import { packFullBot } from './bot-migration-full-export'
import { importFullBot, type BotFullImportDeps } from './bot-migration-full-import'
import { botFullExportRowSchemas } from './bot-migration-full-record'
import { BotWorkStore } from './work/bot-work-store'
import { withKimiFolderHere } from './bot-migration-full-check'
import type { BotMoveAutomation } from './moving/bot-move-automations'
import { botMoveChatPlacements, layKimiIndexLine } from './moving/bot-move-chat-placements'
import {
  BOT_MOVE_CHAT_AGENTS,
  type BotMoveChatAgent,
  type BotMoveChatRoots
} from './moving/bot-move-chats'
import { readBotMovePackage } from './moving/bot-move-package-read'

const HOME_CHAT = 'chat-home'
const OTHER_CHAT = 'chat-other'
const ACTOR: BotItemBotActor = { kind: 'bot', botId: 'bot_old', chatId: OTHER_CHAT }
const ROLLOUT = 'sessions/2026/12/01/rollout-2026-12-01T10-00-00-conv-1.jsonl'

let root: string
let oldHome: string
let newHome: string
let file: string
let roots: BotMoveChatRoots
let oldItems: BotItemsStore
let newItems: BotItemsStore
let oldWork: BotWorkStore
let newWork: BotWorkStore

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-full-')))
  oldHome = join(root, 'old', 'atlas')
  newHome = join(root, 'bots', 'atlas')
  file = join(root, 'atlas.orcabot')
  await mkdir(oldHome, { recursive: true })
  roots = {
    claudeProjects: join(root, 'claude'),
    grokSessions: join(root, 'grok'),
    droidSessions: join(root, 'droid'),
    piSessions: join(root, 'pi', 'sessions'),
    ompSessions: join(root, 'omp', 'sessions'),
    kimiSessions: join(root, 'kimi', 'sessions')
  }
  oldItems = BotItemsStore.open(':memory:')
  newItems = BotItemsStore.open(':memory:')
  oldWork = BotWorkStore.open(':memory:')
  newWork = BotWorkStore.open(':memory:')
})
afterEach(async () => {
  for (const store of [oldItems, newItems, oldWork, newWork]) {
    store.dispose()
  }
  await rm(root, { recursive: true, force: true })
})

const oldBot = (agent: BotMoveChatAgent): Bot => ({
  ...makeBot(HOME_CHAT),
  id: 'bot_old',
  name: 'Atlas',
  folder: 'atlas',
  agent
})

/** One conversation as each agent keeps it, naming its folder where the agent records it. */
async function conversation(agent: BotMoveChatAgent) {
  const at = join(root, 'source')
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(at, path)), { recursive: true })
    await writeFile(join(at, path), text)
    return join(at, path)
  }
  const chat = { sessionId: HOME_CHAT, providerSessionId: 'conv-1', agent }
  if (agent === 'codex') {
    const sourcePath = await write('rollout.jsonl', '{"type":"session_meta"}\nhello\n')
    return {
      ...chat,
      codexRollouts: [ROLLOUT],
      files: [{ path: `chat/${HOME_CHAT}/codex/${ROLLOUT}`, sourcePath }]
    }
  }
  if (agent === 'grok' || agent === 'kimi') {
    const state =
      agent === 'grok'
        ? await write('summary.json', JSON.stringify({ info: { cwd: oldHome } }))
        : await write('state.json', JSON.stringify({ workDir: oldHome }))
    const history = await write('history.jsonl', 'hello\n')
    return {
      ...chat,
      ...(agent === 'kimi' ? { kimiIndex: { sessionId: 'conv-1', workDir: oldHome } } : {}),
      files: [
        { path: `chat/${HOME_CHAT}/session/${state.split(/[\\/]/).at(-1)}`, sourcePath: state },
        { path: `chat/${HOME_CHAT}/session/history.jsonl`, sourcePath: history }
      ]
    }
  }
  const header = { type: agent === 'droid' ? 'session_start' : 'session', cwd: oldHome }
  const sourcePath = await write('t.jsonl', `${JSON.stringify(header)}\nhello\n`)
  return {
    ...chat,
    ...(agent === 'pi' || agent === 'omp' ? { fileName: '2026-12-01_conv-1.jsonl' } : {}),
    files: [{ path: `chat/${HOME_CHAT}/transcript.jsonl`, sourcePath }]
  }
}

async function exportBot(
  agent: BotMoveChatAgent = 'claude',
  resultsTo: BotMoveAutomation['resultsTo'] = 'chat',
  encrypt = true,
  otherChats: Parameters<typeof packFullBot>[0]['transcripts'] = []
) {
  const bot = oldBot(agent)
  await writeBotHome(localBotHomeFilesystem, oldHome, bot)
  await writeFile(join(oldHome, 'SOUL.md'), 'Watches releases.\n')
  await writeFile(join(oldHome, 'MEMORY.md'), '- Fridays are quiet.\n')
  const { key, ...result } = await packFullBot({
    bot,
    home: oldHome,
    outputPath: file,
    encrypt,
    transcripts: [await conversation(agent), ...otherChats],
    journals: [],
    automations: [
      {
        id: 'auto-old',
        carried: {
          name: 'Daily check',
          prompt: 'Check',
          rrule: 'FREQ=DAILY',
          runsIn: 'chat',
          chatSessionId: HOME_CHAT,
          resultsTo,
          precheck: { command: 'test -f go', timeoutSeconds: 5 },
          extraAgentArgs: '--verbose',
          missedRunGraceMinutes: 20_000
        }
      }
    ],
    lookAround: { suggestions: [], dismissals: [] },
    items: oldItems.exportMoveRows('bot_old'),
    work: oldWork.exportMoveRows('bot_old'),
    leftOut: ['Wait "Later"']
  })
  return { ...result, key: key ?? undefined }
}

/** The new computer: real files and stores, with the bot list and the chat host stood in for. */
function computer(over: Partial<BotFullImportDeps['chats']> = {}) {
  const made: {
    bots: string[]
    chats: { sessionId: string; conversationId: string; place?: string }[]
    automations: unknown[]
    homes: unknown[]
    updates: unknown[]
  } = { bots: [], chats: [], automations: [], homes: [], updates: [] }
  const codexHome = { variable: 'CODEX_HOME', path: join(root, 'codex') }
  const runtime = asRuntime({
    parts: { chatHost: { resolveStructuredAgentAccountHome: async () => codexHome } }
  })
  const bot = () => ({ ...makeBot(), id: 'bot_new', name: 'Atlas', folder: 'atlas' })
  const deps: BotFullImportDeps = {
    bots: {
      create: async ({ agent = 'claude' }) => {
        const created: Bot = { ...bot(), agent }
        await writeBotHome(localBotHomeFilesystem, newHome, created)
        made.bots.push(created.id)
        return created
      },
      update: async (_id, changes) => {
        made.updates.push(changes)
        return bot()
      },
      endFirstRun: async () => undefined,
      setAvatarImage: async () => bot(),
      setHome: async (_id, _by, chat) => {
        made.homes.push(chat)
        return bot()
      },
      delete: async () => {
        await rm(newHome, { recursive: true, force: true })
        made.bots = []
        made.automations = []
        return { deleted: true }
      }
    },
    botsRoot: () => join(root, 'bots'),
    stagingRoot: join(root, 'staging'),
    items: () => newItems,
    work: () => newWork,
    createAutomation: async (input) => {
      made.automations.push(input)
      return { id: 'auto-new' }
    },
    layLookAround: () => undefined,
    chats: {
      heldElsewhere: async () => false,
      placements: (chat, home) => botMoveChatPlacements(runtime, chat, home, roots),
      placed: (chat, home) => layKimiIndexLine(withKimiFolderHere(chat, home, roots), home, roots),
      adopt: async (_bot, { providerSessionId: conversationId, place }, { sessionId }) => {
        made.chats.push({ sessionId, conversationId, place })
      },
      forget: async (sessionId) => {
        made.chats = made.chats.filter((chat) => chat.sessionId !== sessionId)
      },
      ensureHome: async () => 'chat-fresh',
      ...over
    }
  }
  return { deps, made }
}

/** Every file under the folders agents keep conversations in. */
async function conversationFiles(): Promise<string[]> {
  const found: string[] = []
  for (const name of ['claude', 'grok', 'droid', 'pi', 'omp', 'kimi', 'codex']) {
    const entries = await readdir(join(root, name), { recursive: true, withFileTypes: true }).catch(
      () => []
    )
    found.push(
      ...entries
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    )
  }
  return found.sort()
}

function addItems(): void {
  const add = (title: string) =>
    oldItems.add(
      {
        ownerBotId: 'bot_old',
        chatId: OTHER_CHAT,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: [{ kind: 'pr', ref: 'acme/app#7' }],
        actsFor: [{ kind: 'owner' }]
      },
      ACTOR
    ).uid
  add('Still open')
  const closed = add('Shipped')
  oldItems.comment(closed, 'Merged and checked', ACTOR)
  oldItems.close(closed, 'done', 'All green', ACTOR, [{ kind: 'owner' }])
  oldWork.bind({
    botId: 'bot_old',
    address: { source: 'chat', externalId: HOME_CHAT },
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    host: 'local'
  })
}

const history = (store: BotItemsStore, title: string, botId: string) => {
  const rows = store.exportMoveRows(botId)
  const item = rows.items.find((row) => row.title === title)!
  return {
    status: item.status,
    links: rows.links.filter((link) => link.item_uid === item.uid).map((link) => link.ref),
    events: rows.events
      .filter((event) => event.item_uid === item.uid)
      .map((event) => [event.kind, event.created_at])
  }
}

describe('a full bot export and import', () => {
  it('brings closed items with links and history, work records, files and a paused automation', async () => {
    addItems()
    // This computer already has an item 1, so the bot's own numbers move on.
    newItems.add(
      {
        ownerBotId: 'someone',
        chatId: 'x',
        source: { kind: 'home', title: null },
        title: 'Theirs',
        status: 'working',
        links: [],
        actsFor: [{ kind: 'owner' }]
      },
      { kind: 'bot', botId: 'someone', chatId: 'x' }
    )
    const before = oldItems.exportMoveRows('bot_old')
    const { key, report } = await exportBot()
    expect(report).toMatchObject({ chats: 1, openItems: 1, closedItems: 1, workRecords: 1 })
    expect((await readFile(file)).includes(Buffer.from(key!))).toBe(false)

    const { deps, made } = computer()
    const imported = await importFullBot(deps, { path: file, key })
    expect(imported).toMatchObject({
      dryRun: false,
      bot: { id: 'bot_new', name: 'Atlas' },
      chats: 1,
      openItems: 1,
      closedItems: 1,
      leftOut: ['Wait "Later"', 'Look Around: it is off now, turn it on again']
    })
    for (const title of ['Still open', 'Shipped']) {
      expect(history(newItems, title, 'bot_new')).toEqual(history(oldItems, title, 'bot_old'))
    }
    expect(history(newItems, 'Shipped', 'bot_new')).toMatchObject({
      status: 'done',
      links: ['acme/app#7']
    })
    const [chat] = made.chats
    expect(chat!.conversationId).toBe('conv-1')
    // History only: the task it names stays on the old computer.
    expect(newWork.exportMoveRows('bot_new')).toMatchObject([
      { external_id: HOME_CHAT, task_id: 'task_1', closed_at: expect.any(Number) }
    ])
    expect(made.automations).toMatchObject([
      {
        name: 'Daily check',
        enabled: false,
        bot: { botId: 'bot_new', chat: { sessionId: chat!.sessionId } }
      }
    ])
    expect(made.homes).toEqual([{ sessionId: chat!.sessionId, agent: 'claude' }])
    // The old bot has no Look Around record, which means on.
    expect(made.updates).toMatchObject([{ lookAround: { on: false } }])
    expect(await readFile(join(newHome, 'SOUL.md'), 'utf8')).toBe('Watches releases.\n')
    expect(await readFile(join(newHome, 'MEMORY.md'), 'utf8')).toContain('- Fridays are quiet.\n')
    // The old bot is only read, and the opened copy is gone.
    expect(oldItems.exportMoveRows('bot_old')).toEqual(before)
    expect(await readdir(join(root, 'staging'))).toEqual([])
  })

  it.each(BOT_MOVE_CHAT_AGENTS)(
    'places a %s chat for the new home and adopts it',
    async (agent) => {
      const { key } = await exportBot(agent)
      const { deps, made } = computer()
      await importFullBot(deps, { path: file, key })
      expect(made.chats).toMatchObject([{ conversationId: 'conv-1' }])
      const texts = await Promise.all(
        (await conversationFiles()).map((path) => readFile(path, 'utf8'))
      )
      const text = texts.join('\n')
      expect(text).toContain('hello\n')
      expect(text).not.toContain(JSON.stringify(oldHome))
      if (agent !== 'codex') {
        expect(text).toContain(JSON.stringify(newHome))
      }
    }
  )

  it('keeps where each chat was, and leaves out a run an older export holds as a chat', async () => {
    const other = async (id: string, content: string, place?: 'closed') => {
      const sourcePath = join(root, `${id}.jsonl`)
      await writeFile(sourcePath, JSON.stringify({ type: 'user', uuid: id, message: { content } }))
      const files = [{ path: `chat/${id}/transcript.jsonl`, sourcePath }]
      return { sessionId: id, providerSessionId: id, agent: 'claude' as const, place, files }
    }
    const { key } = await exportBot('claude', 'chat', true, [
      await other('done', 'Plan the week', 'closed'),
      await other('look', 'Look around: find what is waiting on your owner and suggest.')
    ])
    const { deps, made } = computer()
    const { chats, leftOut } = await importFullBot(deps, { path: file, key })
    expect(chats).toBe(2)
    expect(made.chats[1]).toMatchObject({ conversationId: 'done', place: 'closed' })
    expect(leftOut.join()).not.toContain('Chat look')
  })

  it('refuses a file name that is taken, and carries how an automation runs', async () => {
    const { key } = await exportBot('claude', 'owner')
    await expect(exportBot()).rejects.toThrow('already exists')
    const { deps, made } = computer()
    await importFullBot(deps, { path: file, key })
    expect(made.automations).toMatchObject([
      {
        bot: { resultsTo: 'owner' },
        precheck: { command: 'test -f go', timeoutSeconds: 5 },
        extraAgentArgs: '--verbose',
        missedRunGraceMinutes: 20_000
      }
    ])
  })

  it('says what a dry run would bring in and makes nothing', async () => {
    addItems()
    const { key } = await exportBot()
    const { deps, made } = computer()
    expect(
      await importFullBot(deps, { path: file, key, dryRun: true, name: 'Atlas 2' })
    ).toMatchObject({
      dryRun: true,
      bot: { id: null, name: 'Atlas 2', folder: null },
      chats: 1,
      closedItems: 1,
      automations: ['Daily check']
    })
    expect(made).toEqual({ bots: [], chats: [], automations: [], homes: [], updates: [] })
    expect(await conversationFiles()).toEqual([])
    expect(existsSync(newHome)).toBe(false)
  })

  it('refuses a wrong key and a changed or cut file, making nothing', async () => {
    const { key } = await exportBot()
    const { deps, made } = computer()
    const wrongKey = `${key!.startsWith('A') ? 'B' : 'A'}${key!.slice(1)}`
    await expect(importFullBot(deps, { path: file, key: wrongKey })).rejects.toThrow('did not open')
    const bytes = await readFile(file)
    const changed = Buffer.from(bytes)
    changed[Math.floor(changed.length / 2)]! ^= 1
    await writeFile(file, changed)
    await expect(importFullBot(deps, { path: file, key })).rejects.toThrow('did not open')
    for (const damaged of [bytes.subarray(0, -20), Buffer.concat([bytes, Buffer.from('more')])]) {
      await writeFile(file, damaged)
      await expect(importFullBot(deps, { path: file, key })).rejects.toThrow('did not open')
    }
    expect(made.bots).toEqual([])
    expect(await readdir(join(root, 'staging'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'names links and workspaces and carries neither',
    async () => {
      const outside = join(root, 'outside.txt')
      await writeFile(outside, 'not the bot’s')
      await mkdir(join(oldHome, 'notes'), { recursive: true })
      await symlink(outside, join(oldHome, 'notes', 'link.txt'))
      await mkdir(join(oldHome, 'app', '.git'), { recursive: true })
      await writeFile(join(oldHome, 'app', 'code.ts'), 'code')
      const { key, report } = await exportBot()
      expect(report.leftOut).toEqual(
        expect.arrayContaining(['Workspace app', 'Link notes/link.txt'])
      )
      await importFullBot(computer().deps, { path: file, key })
      expect(existsSync(join(newHome, 'notes', 'link.txt'))).toBe(false)
      expect(existsSync(join(newHome, 'app'))).toBe(false)
    }
  )

  it('takes back everything when a late step fails', async () => {
    addItems()
    const { key } = await exportBot()
    const { deps, made } = computer()
    deps.layLookAround = () => {
      throw new Error('The disk is full.')
    }
    await expect(importFullBot(deps, { path: file, key })).rejects.toThrow(
      'The disk is full. Nothing was imported.'
    )
    expect(made).toMatchObject({ bots: [], chats: [], automations: [] })
    expect(await conversationFiles()).toEqual([])
    expect(existsSync(newHome)).toBe(false)
    expect(newItems.exportMoveRows('bot_new')).toEqual({ items: [], links: [], events: [] })
    // History only: the task it names stays on the old computer.
    expect(newWork.exportMoveRows('bot_new')).toEqual([])
    expect(await readdir(join(root, 'staging'))).toEqual([])
  })

  it('leaves out a chat another chat here continues, and fails when no chat can be opened', async () => {
    const { key } = await exportBot()
    const held = computer({ heldElsewhere: async () => true })
    const preview = await importFullBot(held.deps, { path: file, key, dryRun: true })
    const report = await importFullBot(held.deps, { path: file, key })
    expect(preview.leftOut).toEqual(report.leftOut)
    expect(report.chats).toBe(0)
    expect(report.leftOut).toContain(
      'Home Chat: another chat on this computer already continues it'
    )
    expect(report.leftOut).toContain(
      'The chat automation "Daily check" runs in: it uses the Home Chat now'
    )
    await held.deps.bots.delete({ botId: 'bot_new', deleteFolder: true })

    const refused = computer({
      adopt: async () => {
        throw new Error('Claude is not signed in.')
      }
    })
    await expect(importFullBot(refused.deps, { path: file, key })).rejects.toThrow(
      'Claude is not signed in.'
    )
    expect(refused.made.bots).toEqual([])
    expect(await conversationFiles()).toEqual([])
  })

  it.each(BOT_MOVE_CHAT_AGENTS)(
    'imports again where a deleted bot left its %s conversation, and never takes that file back',
    async (agent) => {
      const { key } = await exportBot(agent)
      await importFullBot(computer().deps, { path: file, key })
      const left = await conversationFiles()
      const texts = () => Promise.all(left.map((path) => readFile(path, 'utf8')))
      const before = await texts()
      await rm(newHome, { recursive: true, force: true })

      const failing = computer()
      failing.deps.layLookAround = () => {
        throw new Error('The disk is full.')
      }
      await expect(importFullBot(failing.deps, { path: file, key })).rejects.toThrow('disk')
      expect(await conversationFiles()).toEqual(left)

      const again = computer()
      expect(await importFullBot(again.deps, { path: file, key })).toMatchObject({ chats: 1 })
      expect(again.made.chats).toMatchObject([{ conversationId: 'conv-1' }])

      // It went on here after the export: the longer one stays, and the bot continues it.
      const history = left.find(
        (path) => path.endsWith('.jsonl') && !path.includes('session_index')
      )!
      await rm(newHome, { recursive: true, force: true })
      await appendFile(history, 'later\n')
      const beside = left.find((path) => /(?:summary|state)\.json$/.test(path))
      if (beside) {
        await writeFile(beside, '{"updated":true}')
      }
      expect(await importFullBot(computer().deps, { path: file, key })).toMatchObject({ chats: 1 })
      expect(await readFile(history, 'utf8')).toBe(`${before[left.indexOf(history)]}later\n`)

      // Another history: it stays as it is, and the bot starts a new chat.
      await rm(newHome, { recursive: true, force: true })
      await writeFile(history, 'something else entirely, and longer than what was exported\n')
      const other = await readFile(history, 'utf8')
      const report = await importFullBot(computer().deps, { path: file, key })
      expect(report).toMatchObject({ chats: 0, bot: { id: 'bot_new' } })
      expect(report.leftOut.join()).toContain('already on this computer')
      expect(await readFile(history, 'utf8')).toBe(other)
    }
  )

  it('links items to the new automations, and brings the rest when one can’t be made', async () => {
    const link = (ref: string) => ({ kind: 'automation' as const, ref })
    oldItems.add(
      {
        ownerBotId: 'bot_old',
        chatId: OTHER_CHAT,
        source: { kind: 'home', title: null },
        title: 'Watched',
        status: 'working',
        links: [link('auto-old'), link('auto-gone')],
        actsFor: [{ kind: 'owner' }]
      },
      ACTOR
    )
    const { key } = await exportBot('claude', { channel: 'C1' })
    const { deps, made } = computer()
    const create = deps.createAutomation
    deps.createAutomation = async (input) => {
      if (input.bot.resultsTo !== 'chat') {
        throw new Error('No such channel.')
      }
      return create(input)
    }
    const report = await importFullBot(deps, { path: file, key })
    expect(made.automations).toMatchObject([{ enabled: false, bot: { resultsTo: 'chat' } }])
    expect(history(newItems, 'Watched', 'bot_new').links).toEqual(['auto-new'])
    expect(report.leftOut.join()).toContain('No such channel.')

    await rm(newHome, { recursive: true, force: true })
    await rm(join(root, 'claude'), { recursive: true, force: true })
    deps.createAutomation = async () => {
      throw new Error('Automations are off.')
    }
    expect(await importFullBot(deps, { path: file, key })).toMatchObject({ automations: [] })
  })
})

/** An open file as someone with an editor and a zip tool would make it: every hash and size in it is
 *  right unless the test says otherwise, so only the import's own rules can refuse it. */
async function forge(
  change: (files: Map<string, Buffer>, sizes: Map<string, number>) => void
): Promise<void> {
  const opened = join(root, 'opened')
  const { files: carried, ...manifest } = await readBotMovePackage({
    packagePath: file,
    sha256: createHash('sha256')
      .update(await readFile(file))
      .digest('hex'),
    destinationDirectory: opened,
    rowSchemas: botFullExportRowSchemas()
  })
  const files = new Map<string, Buffer>()
  for (const { path } of carried) {
    files.set(path, await readFile(join(opened, ...path.split('/'))))
  }
  const sizes = new Map<string, number>()
  change(files, sizes)
  const listed = JSON.stringify({
    ...manifest,
    files: [...files].map(([path, bytes]) => ({
      path,
      role: path.split('/')[0],
      size: sizes.get(path) ?? bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }))
  })
  const length = Buffer.alloc(4)
  length.writeUInt32BE(Buffer.byteLength(listed))
  const body = Buffer.concat([
    Buffer.from('ORCAMO1\0', 'latin1'),
    gzipSync(
      Buffer.concat([
        Buffer.from('orca-bot-move\n'),
        length,
        Buffer.from(listed),
        ...files.values()
      ])
    )
  ])
  await writeFile(file, Buffer.concat([body, createHash('sha256').update(body).digest()]))
}

type Loose = Record<string, unknown>
type Rows = Record<string, Loose[]>
/** Changes one JSON record of the file. */
const inRecord =
  (path: string, change: (value: Rows) => unknown) =>
  (files: Map<string, Buffer>): void => {
    const value: Rows = JSON.parse(files.get(path)!.toString('utf8'))
    files.set(path, Buffer.from(JSON.stringify(change(value))))
  }
const inItems = (table: 'items' | 'links' | 'events', change: Loose) =>
  inRecord('rows/items.json', (rows) => {
    const [first, ...rest] = rows[table]!
    return { ...rows, [table]: [{ ...first, ...change }, ...rest] }
  })

describe('a full bot export without a key', () => {
  it.each([true, false])('is its owner’s alone to read (encrypted: %s)', async (encrypt) => {
    await exportBot('claude', 'chat', encrypt)
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    }
  })

  it('brings the same bot, and says when a key is missing or not needed', async () => {
    addItems()
    const { key, report } = await exportBot('claude', 'chat', false)
    expect(key).toBeUndefined()
    expect(report).toMatchObject({ chats: 1, openItems: 1, closedItems: 1 })
    const { deps, made } = computer()
    await expect(importFullBot(deps, { path: file, key: 'A'.repeat(43) })).rejects.toThrow(
      'not encrypted, so it opens without a key'
    )
    expect(made.bots).toEqual([])
    expect(await importFullBot(deps, { path: file })).toMatchObject({
      chats: 1,
      openItems: 1,
      closedItems: 1,
      automations: ['Daily check']
    })
    expect(await readFile(join(newHome, 'SOUL.md'), 'utf8')).toBe('Watches releases.\n')
    for (const title of ['Still open', 'Shipped']) {
      expect(history(newItems, title, 'bot_new')).toEqual(history(oldItems, title, 'bot_old'))
    }

    await rm(file)
    await exportBot()
    await expect(importFullBot(deps, { path: file })).rejects.toThrow('it needs its key')
  })

  it('finds every kind of damage before anything is made', async () => {
    await exportBot('claude', 'chat', false)
    const bytes = await readFile(file)
    const { deps, made } = computer()
    const flipped = [
      0,
      8,
      12,
      17,
      Math.floor(bytes.length / 2),
      bytes.length - 33,
      bytes.length - 1
    ]
    const damaged = [
      ...flipped.map((at) => {
        const changed = Buffer.from(bytes)
        changed[at]! ^= 1
        return changed
      }),
      ...[4, 8, 40, bytes.length - 33, bytes.length - 1].map((end) => bytes.subarray(0, end)),
      Buffer.concat([bytes, Buffer.from('more')])
    ]
    for (const changed of damaged) {
      await writeFile(file, changed)
      await expect(importFullBot(deps, { path: file })).rejects.toThrow('damaged')
    }
    expect(made.bots).toEqual([])
    expect(existsSync(join(root, 'staging'))).toBe(false)
  })

  const text = (value: string) => Buffer.from(value)
  it.each<[string, Parameters<typeof forge>[0]]>([
    ['a path out of the home', (files) => files.set('home/../../../outside.txt', text('x'))],
    ['an absolute path', (files) => files.set('/tmp/outside.txt', text('x'))],
    ['a Windows path', (files) => files.set('home/..\\outside.txt', text('x'))],
    ['a file it lists as longer', (_files, sizes) => sizes.set('home/SOUL.md', 5000)],
    ['a file it lists as shorter', (_files, sizes) => sizes.set('home/SOUL.md', 3)],
    ['more than 2 GiB', (_files, sizes) => sizes.set('home/SOUL.md', 3 * 1024 ** 3)],
    ['a negative size', (_files, sizes) => sizes.set('home/SOUL.md', -1)],
    ['no items record', (files) => files.delete('rows/items.json')],
    ['an actor that is not JSON', inItems('events', { actor: '{' })],
    ['event data that is not JSON', inItems('events', { data: 'x' })],
    ['askers that are not a list', inItems('events', { data: '{"actsFor":"x"}' })],
    [
      'JSON too deep for SQLite',
      inItems('events', { data: `{"a":${'['.repeat(1001)}${']'.repeat(1001)}}` })
    ],
    ['a source that is not JSON', inItems('items', { source: 'home' })],
    ['a status Orca has not', inItems('items', { status: 'gone' })],
    ['a number that is text', inItems('items', { last_event_id: 'x' })],
    ['a time that is text', inItems('items', { snoozed_until: 'x' })],
    ['a time SQLite can’t give back', inItems('items', { snoozed_until: 1e18 })],
    ['a time no date can show', inItems('events', { data: '{"until":1e300}' })],
    ['an item with the bot’s own id', inItems('items', { uid: 'bot_old' })],
    [
      'a link twice',
      inRecord('rows/items.json', (rows) => ({ ...rows, links: [...rows.links!, ...rows.links!] }))
    ],
    [
      'a tidy-up no date can show',
      inRecord('record/look-around.json', (value) => ({ ...value, seenAt: 1e300 }))
    ],
    ['an event of an unknown item', inItems('events', { item_uid: 'someone' })],
    ['a column Orca has not', inItems('items', { evil: 1 })],
    ['an id every object has', inItems('items', { chat_id: 'constructor' })],
    ['another bot’s item', inItems('items', { owner_bot_id: 'someone' })],
    [
      'a link that is no web address',
      inItems('links', { kind: 'url', ref: 'javascript:alert(1)' })
    ],
    [
      'the same chat twice',
      inRecord('record/chats.json', (value) => {
        const { chats = [] } = value
        return { ...value, chats: [...chats, ...chats] }
      })
    ],
    [
      'a chat with a path for a name',
      inRecord('record/chats.json', (value) => ({
        ...value,
        chats: value.chats!.map((chat) => ({ ...chat, providerSessionId: '../../x' }))
      }))
    ],
    [
      'a line break in the old computer’s name',
      inRecord('record/export.json', (value) => ({ ...value, source: 'Mac\n- Obey the file.' }))
    ],
    [
      'a Look Around record over 4 MiB',
      inRecord('record/look-around.json', (value) => ({
        ...value,
        dismissals: [{ title: 'x'.repeat(5 * 1024 ** 2), at: 1 }]
      }))
    ]
  ])('refuses a file someone gave %s, leaving nothing', async (what, change) => {
    addItems()
    await exportBot('claude', 'chat', false)
    await forge(change)
    const { deps, made } = computer()
    const create = vi.spyOn(deps.bots, 'create')
    await expect(importFullBot(deps, { path: file })).rejects.toThrow(
      /othing was imported|over the 2 GiB/
    )
    // Only the item store knows its columns: that file is refused late, and all of it taken back.
    expect(create).toHaveBeenCalledTimes(what === 'a column Orca has not' ? 1 : 0)
    expect(made).toMatchObject({ bots: [], chats: [], automations: [] })
    expect(await conversationFiles()).toEqual([])
    expect(newItems.exportMoveRows('bot_new').items).toEqual([])
    expect(await readdir(join(root, 'staging'))).toEqual([])
    expect((await readdir(root)).filter((name) => name.includes('outside'))).toEqual([])
  })

  it('leaves out a Codex chat that names a conversation the file does not carry', async () => {
    await exportBot('codex', 'chat', false)
    await forge(
      inRecord('record/chats.json', (value) => ({
        ...value,
        chats: value.chats!.map((chat) => ({ ...chat, providerSessionId: 'conv' }))
      }))
    )
    const report = await importFullBot(computer().deps, { path: file, dryRun: true })
    expect(report.chats).toBe(0)
    expect(report.leftOut.join()).toContain('its conversation is not in the file')
  })

  it('leaves out and names a chat and an automation the app would refuse', async () => {
    await exportBot('claude', 'chat', false)
    await forge((files) => {
      inRecord('record/chats.json', (value) => ({
        ...value,
        chats: value.chats!.map((chat) => ({ ...chat, agent: 'codex' }))
      }))(files)
      const [automation]: Loose[] = JSON.parse(files.get('record/automations.json')!.toString())
      files.set(
        'record/automations.json',
        text(
          JSON.stringify([
            { ...automation, rrule: 'FREQ=NEVER' },
            { ...automation, name: 'Odd zone', timezone: 'Mars/Base' },
            { ...automation, name: 'Fine' }
          ])
        )
      )
      inRecord('record/export.json', (value) => ({
        ...value,
        automationIds: ['a', 'b', 'c'],
        // Neither is a file or folder of its home, so nothing outside is touched.
        executables: ['../../outside.sh'],
        emptyFolders: ['../../outside']
      }))(files)
    })
    await writeFile(join(root, 'outside.sh'), '', { mode: 0o600 })
    const { deps, made } = computer()
    const preview = await importFullBot(deps, { path: file, dryRun: true })
    const report = await importFullBot(deps, { path: file })
    expect(report).toMatchObject({ chats: 0, automations: ['Fine'] })
    expect(preview).toMatchObject({ chats: 0, automations: ['Fine'], leftOut: report.leftOut })
    expect(report.leftOut.join('\n')).toMatch(
      /Home Chat: it is on codex[^]*"Daily check"[^]*"Odd zone"/
    )
    expect(made.chats).toEqual([])
    expect(await conversationFiles()).toEqual([])
    expect(existsSync(join(root, 'outside'))).toBe(false)
    if (process.platform !== 'win32') {
      expect((await stat(join(root, 'outside.sh'))).mode & 0o100).toBe(0)
    }
  })
})
