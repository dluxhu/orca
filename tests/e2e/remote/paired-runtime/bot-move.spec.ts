/**
 * Moving a bot to a paired computer, pressed the way its owner does. This desktop (A) is paired to a
 * headless server (B). The owner presses Move on the card in A's bot's chat; the new bot on B
 * proposes a channel and the owner presses its card, opened in this same window over the pairing;
 * the package is carried over the Orca connection itself and unpacked on B, with the bot's scheduled
 * automation made again there, turned off; a closed chat arrives closed, and a Look around run the
 * package holds as a plain chat (an older pack's) doesn't arrive as one. A second move is cancelled from its
 * card, which deletes the new bot before the old one works again. Both agents are the repo's
 * stream-json Claude stub, so no real agent or account is touched.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { structuredAgentSessionCreateParams } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  claudeStub,
  local,
  onB,
  pairToHostB,
  startServer,
  type Bot,
  type Server
} from './bot-move-two-orcas'

/** A chat of the bot's on this desktop, resumed from a Claude transcript that opens with `prompt`. */
async function resumedChat(
  page: Page,
  paths: { home: string; userData: string },
  bot: Bot,
  prompt: string
): Promise<string> {
  const cwd = path.join(paths.userData, 'bots', bot.folder)
  const providerSessionId = randomUUID()
  const turn = (role: 'user' | 'assistant', text: string, parentUuid: string | null) => ({
    type: role,
    uuid: randomUUID(),
    parentUuid,
    sessionId: providerSessionId,
    cwd,
    timestamp: '2026-12-01T09:00:00.000Z',
    message: { role, content: [{ type: 'text', text }] }
  })
  const asked = turn('user', prompt, null)
  const project = path.join(paths.home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  writeFileSync(
    path.join(project, `${providerSessionId}.jsonl`),
    [asked, turn('assistant', 'Done.', asked.uuid)]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join('')
  )
  const sessionId = randomUUID()
  await local(
    page,
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: `id:folder:${bot.folderWorkspaceId}`,
      agent: 'claude',
      resumeFrom: { providerSessionId },
      randomUuid: randomUUID
    })
  )
  return sessionId
}

/** Opens a bot's chat the way its owner does: its row in the sidebar's Bots list. */
async function openBotChat(page: Page, name: string): Promise<void> {
  // An unread row's name starts with a hidden "Unread:".
  await page
    .getByText(new RegExp(`^(Unread:)?${name}$`))
    .first()
    .click()
}

test('a bot moves to a paired computer by its cards, and a second move is cancelled from its card', async ({
  orcaPage: page,
  electronApp
}) => {
  // Two Orcas start, pair and move two bots: well past the default per-test timeout.
  test.setTimeout(300_000)
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-move-'))
  const stubFolder = path.join(root, 'stub')
  mkdirSync(stubFolder)
  const stub = claudeStub(stubFolder)
  let server: Server | null = null
  try {
    await page.evaluate(async (command) => {
      await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } })
    }, stub)
    server = await startServer(root, stub, '6811')
    const environmentId = await pairToHostB(page, server)
    const botsOn = async (where: 'a' | 'b'): Promise<Bot[]> =>
      (where === 'a'
        ? await local<{ bots: Bot[] }>(page, 'bots.list', {})
        : await onB<{ bots: Bot[] }>(page, environmentId, 'bots.list', {})
      ).bots

    // The bot to move, and what it holds.
    const { bot: mover } = await local<{ bot: Bot }>(page, 'bots.create', {
      name: 'mover',
      agent: 'claude',
      takingOver: true
    })
    await local(page, 'automation.create', {
      name: 'Morning digest',
      prompt: 'Sum up yesterday',
      agentId: 'claude',
      bot: { botId: mover.id, runsIn: 'new', resultsTo: 'chat' },
      rrule: 'FREQ=DAILY;BYHOUR=9',
      dtstart: Date.now(),
      enabled: true
    })
    // Two chats: one the owner closed, and one this Orca doesn't know as a Look around run.
    const paths = await electronApp.evaluate(({ app }) => ({
      home: app.getPath('home'),
      userData: app.getPath('userData')
    }))
    const closedChat = await resumedChat(page, paths, mover, 'Plan the week')
    const lookRun = await resumedChat(
      page,
      paths,
      mover,
      'Look around: find what is waiting on your owner and suggest up to 3 next steps.'
    )
    await expect(
      local(page, 'bots.chats.close', { bot: mover.id, chatIds: [closedChat] })
    ).resolves.toMatchObject({ chats: [{ status: 'closed' }] })
    const { chats: chatsOnA } = await local<{ chats: { id: string; closed: boolean }[] }>(
      page,
      'bots.chats',
      { botId: mover.id, all: true }
    )
    expect(chatsOnA.find((chat) => chat.id === closedChat)?.closed).toBe(true)
    expect(chatsOnA.find((chat) => chat.id === lookRun)?.closed).toBe(false)
    await local(page, 'bots.move.propose', { bot: 'mover', to: 'host-b' })

    // The owner presses Move on the card in the bot's chat.
    await openBotChat(page, 'mover')
    await page.getByRole('button', { name: 'Move to host-b' }).click()
    await expect(page.getByText('Moving to host-b').first()).toBeVisible()
    await expect
      .poll(async () => (await botsOn('a')).find((bot) => bot.id === mover.id)?.name)
      .toBe('mover (old)')
    await expect
      .poll(async () => (await botsOn('b')).find((bot) => bot.name === 'mover')?.move?.role)
      .toBe('moving')
    const newBot = (await botsOn('b')).find((bot) => bot.name === 'mover')!
    expect(newBot.paused).toBe(true)

    // The new bot proposes a channel from its own chat, as its agent would.
    await expect
      .poll(async () => (await botsOn('b')).find((bot) => bot.id === newBot.id)?.chatSessionId)
      .toBeTruthy()
    const chatSessionId = (await botsOn('b')).find((bot) => bot.id === newBot.id)!.chatSessionId!
    const proposed = spawnSync(
      process.execPath,
      [
        path.join(process.cwd(), 'out', 'cli', 'index.js'),
        'bot',
        'move',
        'propose-channel',
        '--channel',
        'a local copy',
        '--reason',
        'both computers are this Mac',
        '--setup',
        'Tailscale file sending is off'
      ],
      {
        env: {
          ...server.env,
          ORCA_USER_DATA_PATH: server.userDataDir,
          ORCA_AGENT_SESSION_ID: chatSessionId
        },
        encoding: 'utf8'
      }
    )
    expect(proposed.status, proposed.stdout + proposed.stderr).toBe(0)

    // The owner presses the channel card, in the new bot's chat on host-b, in this window.
    await openBotChat(page, 'mover')
    await page.getByRole('button', { name: 'Use a local copy' }).click()
    await expect(page.getByText('Confirmed: a local copy')).toBeVisible()
    await expect
      .poll(async () => (await botsOn('b')).find((bot) => bot.id === newBot.id)?.move?.step)
      .toBe('carry')

    // Packed, carried over the pairing, unpacked: the new bot works and the old one only answers.
    const packed = await local<{ path: string; bytes: number }>(page, 'bots.move.owner', {
      action: 'pack',
      botId: mover.id
    })
    await expect(
      local(page, 'bots.move.owner', { action: 'carry', botId: mover.id })
    ).resolves.toEqual({ bytes: packed.bytes })
    const inbox = path.join(server.userDataDir, 'bot-moves', newBot.move!.id, 'inbox')
    expect(
      readFileSync(path.join(inbox, 'package.orcamove')).equals(readFileSync(packed.path))
    ).toBe(true)
    await onB(page, environmentId, 'bots.move.owner', { action: 'unpack', botId: newBot.id })
    const { chats: chatsOnB } = await onB<{ chats: { home: boolean; closed: boolean }[] }>(
      page,
      environmentId,
      'bots.chats',
      { botId: newBot.id, all: true }
    )
    expect(chatsOnB.filter((chat) => !chat.home)).toEqual([
      expect.objectContaining({ closed: true })
    ])
    const { automations: onBAutomations } = await onB<{
      automations: { name: string; enabled: boolean; bot?: { botId: string } }[]
    }>(page, environmentId, 'automation.list', {})
    expect(
      onBAutomations
        .filter((automation) => automation.bot?.botId === newBot.id)
        .map(({ name, enabled }) => ({ name, enabled }))
    ).toEqual([{ name: 'Morning digest', enabled: false }])
    const moved = (await botsOn('b')).find((bot) => bot.id === newBot.id)!
    expect(moved.paused).toBe(false)
    expect(moved.move).toBeUndefined()
    expect(
      readFileSync(path.join(server.userDataDir, 'bots', moved.folder, 'MOVED.md'), 'utf8')
    ).toContain('mover (old)')
    const old = (await botsOn('a')).find((bot) => bot.id === mover.id)!
    expect(old.paused).toBe(true)
    expect(old.move?.role).toBe('old')

    // A second move, cancelled from its card: the new bot goes first, then the old one works again.
    const { bot: stayer } = await local<{ bot: Bot }>(page, 'bots.create', {
      name: 'stayer',
      agent: 'claude',
      takingOver: true
    })
    await local(page, 'bots.move.propose', { bot: 'stayer', to: 'host-b' })
    await openBotChat(page, 'stayer')
    await page.getByRole('button', { name: 'Move to host-b' }).click()
    await expect
      .poll(async () => (await botsOn('b')).some((bot) => bot.name === 'stayer'))
      .toBe(true)
    await page.getByRole('button', { name: 'Cancel move' }).click()
    // The card offers the move again: the bot is back as it was.
    await expect(page.getByRole('button', { name: 'Move to host-b' })).toBeVisible()
    await expect
      .poll(async () => (await botsOn('b')).some((bot) => bot.name === 'stayer'))
      .toBe(false)
    const restored = (await botsOn('a')).find((bot) => bot.id === stayer.id)!
    expect(restored.name).toBe('stayer')
    expect(restored.paused).toBe(false)
    expect(restored.move).toBeUndefined()

    // The old bot's Settings › Computer shows the move done, and Keep stops its reminders.
    await page.evaluate((botId) => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
      state.openSettingsPage()
    }, mover.id)
    await page.locator('[data-settings-page="computer"]').first().click()
    await expect(page.getByText('Moved', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Keep, no reminders' }).click()
    await expect(page.getByText('Kept', { exact: true })).toBeVisible()
    await expect
      .poll(async () => (await botsOn('a')).find((bot) => bot.id === mover.id)?.move)
      .toMatchObject({ keep: true })
  } finally {
    if (server) {
      await stopServeElectronAppForE2E(server.app).catch(() => undefined)
      rmSync(server.userDataDir, { recursive: true, force: true })
    }
    rmSync(root, { recursive: true, force: true })
  }
})
