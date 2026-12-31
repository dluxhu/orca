/**
 * What a moved bot's chat shows on the new computer. The chat holds a folded turn with a tool's
 * output and a compaction, an item note, an automation's run and mail from another bot; after the
 * move it is compared with the old computer's, entry by entry. A second bot moves with a package from
 * before packages held those records: its chat is rebuilt from the transcript, goes on, and is then
 * repaired from the old bot, twice, goes on across a restart of its Orca, and is put back.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { BOT_ITEMS_MIGRATIONS } from '../../../../src/main/bots/bot-items-schema'
import { writeBotMovePackage } from '../../../../src/main/bots/moving/bot-move-package'
import { readBotMovePackage } from '../../../../src/main/bots/moving/bot-move-package-read'
import {
  claudeStub,
  local,
  onB,
  pairToHostB,
  restartServer,
  startServer,
  type Bot,
  type Server
} from './bot-move-two-orcas'

type HistoryPage = { fence: number; items: AgentJournalRenderItem[] }
type Repair = { chats: { outcome: string; reason?: string; kept?: number }[]; absent: string[] }

/** One computer's calls, and its own CLI: as the owner, or as an agent's chat with `chat`. */
type Computer = {
  call: <T>(method: string, params: unknown) => Promise<T>
  cli: <T>(args: string[], chat?: string) => T
  userData: string
}

function cliOn(env: NodeJS.ProcessEnv, userData: string): Computer['cli'] {
  return <T>(args: string[], chat?: string): T => {
    const { ORCA_AGENT_SESSION_ID: _chat, ...rest } = env
    const ran = spawnSync(
      process.execPath,
      [path.join(process.cwd(), 'out', 'cli', 'index.js'), ...args, '--json'],
      {
        env: {
          ...rest,
          ORCA_USER_DATA_PATH: userData,
          ...(chat ? { ORCA_AGENT_SESSION_ID: chat } : {})
        },
        encoding: 'utf8'
      }
    )
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)
    return JSON.parse(ran.stdout).result
  }
}

async function history(on: Computer, sessionId: string): Promise<HistoryPage> {
  const { page } = await on.call<{ page: HistoryPage }>('agentSession.history', {
    sessionId,
    direction: 'tail',
    limit: 200
  })
  return page
}

const textOf = ({ body }: AgentJournalRenderItem): string =>
  body.kind === 'message'
    ? body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    : ''

const replies = (items: readonly AgentJournalRenderItem[]) =>
  items.filter(
    (item) => item.body.kind === 'message' && item.body.role === 'assistant' && textOf(item) !== ''
  ).length

/** Waits until `done` holds for the chat's entries and nothing runs; the entries then. */
async function settled(
  on: Computer,
  sessionId: string,
  done: (items: AgentJournalRenderItem[]) => boolean
): Promise<AgentJournalRenderItem[]> {
  let items: AgentJournalRenderItem[] = []
  await expect
    .poll(
      async () => {
        try {
          ;({ items } = await history(on, sessionId))
        } catch (error) {
          // What a read that kept losing to a starting turn answers: ask again.
          if (String(error).includes('journalUnavailable')) {
            return false
          }
          throw error
        }
        return (
          done(items) && !items.some(({ body }) => body.kind === 'turn' && body.state === 'running')
        )
      },
      { timeout: 60_000 }
    )
    .toBe(true)
  return items
}

const replied = (count: number) => (items: AgentJournalRenderItem[]) => replies(items) === count

/** Sends as the chat's composer does. */
async function sendTo(on: Computer, sessionId: string, text: string): Promise<void> {
  const sent = await on.call<{ ok: boolean }>(
    'agentSession.send',
    structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: (await history(on, sessionId)).fence,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
    })
  )
  expect(sent).toMatchObject({ ok: true })
}

/** The arguments of the agent process that got the last prompt. */
function lastPromptedLaunch(stubFolder: string): string {
  const lines = (name: string) =>
    readFileSync(path.join(stubFolder, name), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const { pid } = lines('launches.jsonl.requests.jsonl').findLast(({ type }) => type === 'user')
  return lines('launches.jsonl')
    .findLast((launch) => launch.pid === pid)
    .args.join(' ')
    .replaceAll('=', ' ')
}

/** The moved bot has answered its first turn here, which tells it about MOVED.md. */
const startedHere = (items: AgentJournalRenderItem[]): boolean => {
  const told = items.findIndex((item) => textOf(item).includes('MOVED.md in your home'))
  return told !== -1 && replies(items.slice(told)) === 1
}

/** The entries as the chat shows them, with this computer's own names for things made neutral. */
function look(items: readonly AgentJournalRenderItem[], own: Record<string, string>): unknown[] {
  const turns = items.map(({ itemId }) => itemId)
  const text = Object.entries(own).reduce(
    (json, [from, to]) => json.replaceAll(from, to),
    JSON.stringify(
      items.map(({ body, observedAt, turnScope }) => ({
        body,
        observedAt,
        turn: turnScope?.kind === 'turn' ? turns.indexOf(turnScope.turnItemId) : turnScope?.kind
      }))
    )
  )
  // The card that started the move can't be pressed on the new computer.
  return JSON.parse(text, (key, value: unknown) =>
    key === 'uid' || key === 'botMove' ? undefined : value
  )
}

/** The package as an Orca from before chat records packed it, put in the new computer's inbox. */
async function withoutRecords(folderOnA: string, folderOnB: string, root: string): Promise<void> {
  const sent = JSON.parse(readFileSync(path.join(folderOnA, 'sent.json'), 'utf8'))
  const opened = path.join(root, 'opened')
  const manifest = await readBotMovePackage({
    packagePath: sent.path,
    sha256: sent.sha256,
    key: sent.key,
    destinationDirectory: opened,
    rowSchemas: { items: BOT_ITEMS_MIGRATIONS.length, work: 1 }
  })
  const kept = manifest.files.filter((file) => !file.path.endsWith('/records.jsonl'))
  expect(kept.length).toBeLessThan(manifest.files.length)
  const { sha256, key, bytes } = await writeBotMovePackage({
    outputPath: path.join(folderOnB, 'inbox', 'package.orcamove'),
    moveId: manifest.moveId,
    botName: manifest.botName,
    rowSchemas: manifest.rowSchemas,
    entries: kept.map((file) => ({
      path: file.path,
      sourcePath: path.join(opened, ...file.path.split('/'))
    }))
  })
  const statePath = path.join(folderOnB, 'state.json')
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  writeFileSync(statePath, JSON.stringify({ ...state, package: { sha256, key, bytes } }))
}

test('a moved chat looks as it did, and an earlier move is repaired to the same look', async ({
  orcaPage: page,
  electronApp
}) => {
  // Two Orcas start, one twice, and two bots move, each through several turns.
  test.setTimeout(480_000)
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-move-history-'))
  const stubFolder = path.join(root, 'stub')
  mkdirSync(stubFolder)
  const stub = claudeStub(stubFolder, true)
  let server: Server | null = null
  try {
    await page.evaluate(async (command) => {
      await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } })
    }, stub)
    server = await startServer(root, stub, '6812')
    const environmentId = await pairToHostB(page, server)
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const a: Computer = {
      call: (method, params) => local(page, method, params),
      cli: cliOn(process.env, userData),
      userData
    }
    const b: Computer = {
      call: (method, params) => onB(page, environmentId, method, params),
      cli: cliOn(server.env, server.userDataDir),
      userData: server.userDataDir
    }

    const { bot: sender } = await a.call<{ bot: Bot }>('bots.create', {
      name: 'sender',
      agent: 'claude',
      takingOver: true
    })
    const senderChat = await openHomeChat(a, sender.id)

    // Moved with its records.
    const carried = await filledBot(a, 'carried', senderChat)
    const moved = await move(a, b, carried)
    const { before } = moved
    await b.call('bots.move.owner', { action: 'unpack', botId: moved.newBot.id })
    const chat = await homeChat(b, moved.newBot.id, moved.newBot.chatSessionId)
    const after = await settled(b, chat, startedHere)
    const here = moved.ownNames(moved.newBot, chat)
    expect(look(after.slice(0, before.length), here)).toEqual(look(before, moved.there))
    const [note, ...later] = after.slice(before.length)
    expect(note!.body).toEqual({
      kind: 'status',
      text: expect.stringMatching(/^Moved from [^\n]{1,200}\.$/)
    })
    expect(later.flatMap(({ body }) => (body.kind === 'message' ? [body.role] : []))).toEqual([
      'user',
      'assistant'
    ])

    // Moved with a package that has none: rebuilt from the transcript, and it goes on.
    const early = await filledBot(a, 'early', senderChat)
    const old = await move(a, b, early)
    const moveId = old.newBot.move!.id
    await withoutRecords(
      path.join(a.userData, 'bot-moves', moveId),
      path.join(b.userData, 'bot-moves', moveId),
      root
    )
    await b.call('bots.move.owner', { action: 'unpack', botId: old.newBot.id })
    const oldChat = await homeChat(b, old.newBot.id, old.newBot.chatSessionId)
    const rebuilt = await settled(b, oldChat, startedHere)
    expect(rebuilt.some(({ body }) => body.kind === 'message' && body.role === 'tool')).toBe(true)

    // Repaired from the old bot: a dry run changes nothing, and a second run changes nothing more.
    const packed = a.cli<{ path: string; keyPath: string }>([
      'bot',
      'move',
      'pack-history',
      '--bot',
      early.id
    ])
    const repair = (...flags: string[]) =>
      server &&
      b.cli<Repair>([
        'bot',
        'move',
        'repair-history',
        '--bot',
        old.newBot.id,
        ...(flags.includes('--undo') ? [] : ['--file', packed.path, '--key-file', packed.keyPath]),
        ...flags
      ])
    expect(repair()).toMatchObject({ chats: [{ outcome: 'change' }], absent: [] })
    expect((await history(b, oldChat)).items).toEqual(rebuilt)
    expect(repair('--apply')).toMatchObject({ chats: [{ outcome: 'change' }], absent: [] })
    const repaired = (await history(b, oldChat)).items
    expect(look(repaired.slice(0, old.before.length), old.ownNames(old.newBot, oldChat))).toEqual(
      look(old.before, old.there)
    )
    const since = (items: readonly AgentJournalRenderItem[], from: number) =>
      items.slice(from).map(({ itemId, body, observedAt, turnScope }) => ({
        itemId,
        // An agent that starts again marks the newest turn's usage as unknown.
        body: body.kind === 'turn' ? { ...body, contextUsage: undefined } : body,
        observedAt,
        turnScope
      }))
    const kept = repaired.length - old.before.length - 1
    expect(kept).toBeGreaterThan(1)
    expect(since(repaired, repaired.length - kept)).toEqual(since(rebuilt, rebuilt.length - kept))
    expect(repair('--apply')).toMatchObject({ chats: [{ outcome: 'unchanged' }] })
    expect((await history(b, oldChat)).items).toEqual(repaired)

    // It goes on, also after its Orca restarts: the same Claude conversation, with nothing twice.
    const conversation = repaired.flatMap(
      ({ itemId }) => /^claude:([^:]+):/.exec(itemId)?.[1] ?? []
    )
    expect(new Set(conversation).size).toBe(1)
    await sendTo(b, oldChat, 'after the repair')
    await settled(b, oldChat, replied(replies(repaired) + 1))
    server = await restartServer(server, '6812')
    await expect
      .poll(async () => (await botOn(b, old.newBot.id).catch(() => undefined))?.id, {
        timeout: 60_000
      })
      .toBe(old.newBot.id)
    await sendTo(b, oldChat, 'after the restart')
    const goneOn = await settled(b, oldChat, replied(replies(repaired) + 2))
    expect(lastPromptedLaunch(stubFolder)).toContain(`--resume ${conversation[0]}`)
    expect(since(goneOn.slice(0, repaired.length), 0)).toEqual(since(repaired, 0))
    const added = goneOn.slice(repaired.length)
    expect(
      added.flatMap((item) =>
        item.body.kind === 'message' && item.body.role === 'user' ? [textOf(item)] : []
      )
    ).toEqual(['after the repair', 'after the restart'])

    expect(repair('--undo')).toMatchObject({ chats: [{ outcome: 'change' }], absent: [] })
    expect(since((await history(b, oldChat)).items, 0)).toEqual([
      ...since(rebuilt, 0),
      ...since(added, 0)
    ])
  } catch (error) {
    // The server is this test's own process, so only this shows why it refused.
    console.log(`host-b errors:\n${server?.errors().slice(-30_000)}`)
    throw error
  } finally {
    if (server) {
      await stopServeElectronAppForE2E(server.app).catch(() => undefined)
      rmSync(server.userDataDir, { recursive: true, force: true })
    }
    rmSync(root, { recursive: true, force: true })
  }
})

const botOn = async (on: Computer, botId: string): Promise<Bot | undefined> =>
  (await on.call<{ bots: Bot[] }>('bots.list', {})).bots.find((bot) => bot.id === botId)

/** The bot's Home chat, made when it has none yet. */
async function openHomeChat(on: Computer, botId: string): Promise<string> {
  return (await on.call<{ sessionId: string }>('bots.chat.open', { botId })).sessionId
}

/** The bot's Home chat, once it has one other than `not`. */
async function homeChat(on: Computer, botId: string, not: string | null = null): Promise<string> {
  await expect
    .poll(async () => {
      const chat = (await botOn(on, botId))?.chatSessionId ?? null
      return chat !== null && chat !== not
    })
    .toBe(true)
  return (await botOn(on, botId))!.chatSessionId!
}

/** A bot on this desktop whose Home chat holds one of everything a chat shows. */
async function filledBot(a: Computer, name: string, senderChat: string): Promise<Bot> {
  const { bot } = await a.call<{ bot: Bot }>('bots.create', {
    name,
    agent: 'claude',
    takingOver: true
  })
  const chat = await openHomeChat(a, bot.id)
  const start = replies((await history(a, chat)).items)
  await sendTo(a, chat, 'use-tool, then compact-here')
  await settled(a, chat, replied(start + 1))
  a.cli(['bot', 'item', 'add', '--title', 'Water the plants'], chat)
  await expect
    .poll(async () =>
      (await history(a, chat)).items.some(({ body }) => body.kind === 'bot-item-note')
    )
    .toBe(true)
  const { automation } = await a.call<{ automation: { id: string } }>('automation.create', {
    name: `Digest for ${name}`,
    prompt: 'Sum up yesterday',
    agentId: 'claude',
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
    rrule: 'FREQ=DAILY;BYHOUR=9',
    dtstart: Date.now(),
    enabled: false
  })
  a.cli(['automations', 'run', '--id', automation.id])
  await settled(a, chat, replied(start + 2))
  a.cli(
    [
      'orchestration',
      'send',
      '--to',
      `bot:${name}`,
      '--type',
      'question',
      '--subject',
      'Any news?',
      '--body',
      'Tell me what changed.'
    ],
    senderChat
  )
  const bodies = (await settled(a, chat, replied(start + 3))).map(({ body }) => body)
  expect(bodies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'turn', state: 'completed' }),
      expect.objectContaining({ kind: 'tool-call', output: expect.anything() }),
      expect.objectContaining({ kind: 'bot-item-note' }),
      expect.objectContaining({ kind: 'message', role: 'user', origin: 'automation-run' }),
      expect.objectContaining({ kind: 'message', role: 'user', from: expect.anything() })
    ])
  )
  return bot
}

/** Moves the bot up to its package in the new computer's inbox. */
async function move(a: Computer, b: Computer, bot: Bot) {
  const chat = await openHomeChat(a, bot.id)
  const start = replies((await history(a, chat)).items)
  await a.call('bots.move.owner', { action: 'start', botId: bot.id, to: 'host-b' })
  const { move: record, folder } = (await botOn(a, bot.id))!
  const made = async () =>
    (await b.call<{ bots: Bot[] }>('bots.list', {})).bots.find(
      (entry) => entry.move?.id === record!.id
    )
  await expect.poll(async () => (await made())?.move?.role).toBe('moving')
  const { id } = (await made())!
  await homeChat(b, id)
  const newBot = (await made())!
  // The old bot is told of its move in a turn of its own.
  const before = await settled(a, chat, replied(start + 1))
  await b.call('bots.move.owner', {
    action: 'confirm-channel',
    botId: newBot.id,
    channel: 'a local copy'
  })
  await a.call('bots.move.owner', { action: 'pack', botId: bot.id })
  await a.call('bots.move.owner', { action: 'carry', botId: bot.id })
  const names = (on: Computer, own: Bot, sessionId: string): Record<string, string> => ({
    [path.join(on.userData, 'bots', own.folder)]: '<home>',
    [sessionId]: '<chat>',
    [own.id]: '<bot>'
  })
  const there = names(a, { ...bot, folder }, chat)
  // A message keeps the old computer's ids in its text and sender: it is history.
  const ownNames = (own: Bot, sessionId: string) => ({ ...there, ...names(b, own, sessionId) })
  return { newBot, before, ownNames, there }
}
