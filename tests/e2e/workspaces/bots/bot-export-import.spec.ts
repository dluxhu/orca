/**
 * A bot goes to another computer and back by files alone. This desktop (A) exports it from its
 * settings, encrypted; a headless server (B) that A never paired imports it with `orca bot import`,
 * and its chat goes on there; B exports it again and A imports that file from New bot's menu.
 * A closed chat arrives closed, and a Look around run the file holds as a plain chat (an older
 * export's) stays out.
 * Then the other three kinds of file: everything without a key, and the basics of #73713 with a key
 * and without one, over one request's size, with a second import that keeps edits.
 * Both agents are the repo's stream-json Claude stub, so no real agent or account is touched.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page
} from '@stablyai/playwright-test'
import { structuredAgentSessionCreateParams } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { createElectronHomeIsolation } from '../../desktop/electron-fixtures/electron-home-isolation'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { getE2ECompletedOnboardingProfile } from '../../desktop/electron-fixtures/e2e-completed-onboarding-profile'

type Bot = {
  id: string
  name: string
  folder: string
  folderWorkspaceId: string
  chatSessionId: string | null
}
type Computer = { userData: string; home: string; launches: string }
type Item = { number: number; title: string; status: string }

/** A `claude` that runs the repo's stream-json stub and logs how it was started. */
function claudeStub(folder: string): { command: string; launches: string } {
  mkdirSync(folder)
  const script = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const command = path.join(folder, 'claude')
  const launches = path.join(folder, 'launches.jsonl')
  writeFileSync(launches, '')
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  writeFileSync(
    command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} ${quote(launches)} "$@"\n`
  )
  chmodSync(command, 0o755)
  return { command, launches }
}

const launchArgs = (computer: Computer): string[][] =>
  readFileSync(computer.launches, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const entry: { args?: string[] } = JSON.parse(line)
      return entry.args ? [entry.args] : []
    })

/** `orca …` against one computer's own Orca, as its owner's terminal runs it. */
function orca(computer: Computer, args: string[], chat?: string) {
  const { ORCA_AGENT_SESSION_ID: _chat, ...inherited } = process.env
  void _chat
  const ran = spawnSync(
    process.execPath,
    [path.join(process.cwd(), 'out', 'cli', 'index.js'), ...args],
    {
      env: {
        ...inherited,
        HOME: computer.home,
        ORCA_USER_DATA_PATH: computer.userData,
        ...(chat ? { ORCA_AGENT_SESSION_ID: chat } : {})
      },
      encoding: 'utf8'
    }
  )
  return { status: ran.status, text: ran.stdout + ran.stderr }
}

function orcaJson<T>(computer: Computer, args: string[], chat?: string): T {
  const ran = orca(computer, [...args, '--json'], chat)
  expect(ran.status, ran.text).toBe(0)
  const answer: { result: T } = JSON.parse(ran.text)
  return answer.result
}

async function startServer(root: string, stub: string) {
  const userData = mkdtempSync(path.join(root, 'host-b-'))
  const profile = getE2ECompletedOnboardingProfile()
  writeFileSync(
    path.join(userData, 'orca-data.json'),
    JSON.stringify({
      ...profile,
      settings: { ...profile.settings, agentCmdOverrides: { claude: stub } }
    })
  )
  const { ELECTRON_RUN_AS_NODE: _unused, ...cleanEnv } = process.env
  void _unused
  const isolation = createElectronHomeIsolation({
    inheritedEnv: cleanEnv,
    launchEnv: { NODE_ENV: 'development', ORCA_E2E_HEADLESS: '1', ORCA_BACKGROUND_LAUNCH: '1' },
    extraEnv: {},
    userDataDir: userData
  })
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(path.join(process.cwd(), 'out', 'main', 'index.js'), false),
      '--serve',
      '--serve-json',
      '--serve-port',
      '6812',
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env: isolation.env
  })
  try {
    let text = ''
    const pairingUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`host-b not ready: ${text}`)), 120_000)
      app.process().stdout!.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        const url = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)?.[1]
        if (url) {
          clearTimeout(timer)
          resolve(url)
        }
      })
    })
    return { app, userData, home: isolation.isolatedHome, pairingUrl }
  } catch (error) {
    await stopServeElectronAppForE2E(app).catch(() => undefined)
    throw error
  }
}

type Call = <T>(method: string, params: unknown) => Promise<T>

/** This window's calls on its own runtime, or on a paired one. */
function caller(page: Page, environmentId?: string): Call {
  return async <T>(method: string, params: unknown) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose result it reads, as the CLI's typed calls do.
    page.evaluate(
      async ({ environmentId, method, params }) => {
        const response = environmentId
          ? await window.api.runtimeEnvironments.call({ selector: environmentId, method, params })
          : await window.api.runtime.call({ method, params })
        if (!response.ok) {
          throw new Error(JSON.stringify(response.error))
        }
        return response.result
      },
      { environmentId, method, params }
    ) as Promise<T>
}

/** Sends one message to a bot's chat and waits for the agent's answer. */
async function say(call: Call, sessionId: string, text: string): Promise<void> {
  const tail = () =>
    call<{ page: { fence: number | null } }>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 20
    })
  const { page } = await tail()
  const sent = await call<{ ok: boolean }>(
    'agentSession.send',
    structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: page.fence,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
    })
  )
  expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true })
}

const pickNext = (app: ElectronApplication, picked: string) =>
  app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, picked)

test('a bot goes to another computer and back in files', async ({
  electronApp,
  orcaPage: page
}, testInfo) => {
  // Two apps start, each with a cold start of up to two minutes.
  test.setTimeout(300_000)
  const root = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-files-'))
  const onA = caller(page)
  const stubA = claudeStub(path.join(root, 'stub-a'))
  const stubB = claudeStub(path.join(root, 'stub-b'))
  let server: Awaited<ReturnType<typeof startServer>> | null = null
  try {
    const a: Computer = {
      ...(await electronApp.evaluate(({ app }) => ({
        userData: app.getPath('userData'),
        home: app.getPath('home')
      }))),
      launches: stubA.launches
    }
    await page.evaluate(async (command) => {
      await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude: command } })
    }, stubA.command)

    // The bot, with a chat, an open and a closed item, an automation, and files of several kinds.
    const { bot: atlas } = await onA<{ bot: Bot }>('bots.create', {
      name: 'Atlas',
      agent: 'claude',
      takingOver: true
    })
    const { sessionId: chat } = await onA<{ sessionId: string }>('bots.chat.open', {
      botId: atlas.id
    })
    await say(onA, chat, 'Remember the blue notebook.')
    const startedOn = () =>
      launchArgs(a)
        .map((args) => /--session-id[= ]([0-9a-f-]{36})/.exec(args.join(' '))?.[1])
        .find(Boolean)
    await expect.poll(startedOn, { timeout: 30_000 }).toBeTruthy()
    const conversation = startedOn()!
    const homeA = path.join(a.userData, 'bots', atlas.folder)
    // The stub keeps no transcript, so the test writes the one Claude would.
    const transcript = (computer: Computer, id: string) => {
      const projects = path.join(computer.home, '.claude', 'projects')
      return existsSync(projects)
        ? readdirSync(projects, { recursive: true, encoding: 'utf8' })
            .filter((file) => file.endsWith(`${id}.jsonl`))
            .map((file) => path.join(projects, file))
        : []
    }
    const bucket = path.join(a.home, '.claude', 'projects', homeA.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(bucket, { recursive: true })
    const writeTranscript = (id: string, asked: string) =>
      writeFileSync(
        path.join(bucket, `${id}.jsonl`),
        `${JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd: homeA,
          uuid: randomUUID(),
          parentUuid: null,
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: asked }
        })}\n`
      )
    writeTranscript(conversation, 'Remember the blue notebook.')
    // Two more chats: one the owner closed, and one this Orca doesn't know as a Look around run.
    const resumedChat = async (asked: string) => {
      const ids = { chat: randomUUID(), conversation: randomUUID() }
      writeTranscript(ids.conversation, asked)
      await onA(
        'agentSession.create',
        structuredAgentSessionCreateParams({
          sessionId: ids.chat,
          worktree: `id:folder:${atlas.folderWorkspaceId}`,
          agent: 'claude',
          resumeFrom: { providerSessionId: ids.conversation },
          randomUuid: randomUUID
        })
      )
      return ids
    }
    const closedChat = await resumedChat('Plan the week')
    const lookRun = await resumedChat(
      'Look around: find what is waiting on your owner and suggest up to 3 next steps.'
    )
    await expect(
      onA('bots.chats.close', { bot: atlas.id, chatIds: [closedChat.chat] })
    ).resolves.toMatchObject({ chats: [{ status: 'closed' }] })
    mkdirSync(path.join(homeA, 'memory'), { recursive: true })
    writeFileSync(path.join(homeA, 'memory', 'people.md'), '- Kim likes tea\n')
    const picture = Buffer.alloc(2_000_000, 7)
    writeFileSync(path.join(homeA, 'picture.bin'), picture)
    writeFileSync(path.join(homeA, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 })
    symlinkSync(root, path.join(homeA, 'outside'))
    orca(a, ['bot', 'item', 'add', '--title', 'Still open', '--done-means', 'It is done'], chat)
    const closed = orcaJson<{ item: Item }>(
      a,
      ['bot', 'item', 'add', '--title', 'Long finished', '--done-means', 'It is done'],
      chat
    )
    const done = orca(a, ['bot', 'item', 'done', String(closed.item.number), '--note', 'ok'], chat)
    expect(done.status, done.text).toBe(0)
    await onA('automation.create', {
      name: 'Morning digest',
      prompt: 'Sum up yesterday',
      agentId: 'claude',
      bot: { botId: atlas.id, runsIn: 'new', resultsTo: 'chat' },
      rrule: 'FREQ=DAILY;BYHOUR=9',
      dtstart: Date.now(),
      enabled: true
    })

    // The owner exports it from Settings › Computer.
    const exports = path.join(root, 'exports')
    mkdirSync(exports)
    await pickNext(electronApp, exports)
    await page.evaluate((botId) => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
      state.openSettingsPage()
    }, atlas.id)
    await page.locator('[data-settings-page="computer"]').first().click()
    await page.getByRole('button', { name: 'Export…' }).click()
    // The bot's turn may still be ending: the window says so and offers the export again.
    await expect(async () => {
      await page.getByRole('button', { name: 'Export to a folder…' }).click({ timeout: 10_000 })
      await expect(page.getByLabel('Key', { exact: true })).toBeVisible({ timeout: 10_000 })
    }).toPass({ timeout: 60_000 })
    await expect(
      page.getByRole('heading', { name: 'Atlas is exported' }).locator('span')
    ).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('export-done.png') })
    const key = await page.getByLabel('Key', { exact: true }).inputValue()
    const [file] = readdirSync(exports)
    const sealed = path.join(exports, file!)
    expect(file).toMatch(/^Atlas .*\.orcabot$/)
    expect(readFileSync(sealed).includes('blue notebook')).toBe(false)
    expect(readFileSync(sealed).includes(key)).toBe(false)
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('Key', { exact: true })).toBeVisible()
    // Leaving the page it was opened from must not take the key away.
    await page.evaluate(() => window.__store!.getState().closeSettingsPage())
    await expect(page.locator('[data-settings-page="computer"]')).toHaveCount(0)
    await expect(page.getByLabel('Key', { exact: true })).toHaveValue(key)
    await page.getByRole('button', { name: 'Done' }).click()

    // Computer B, never paired: the wrong key opens nothing, the right one brings the bot.
    server = await startServer(root, stubB.command)
    const b: Computer = { userData: server.userData, home: server.home, launches: stubB.launches }
    const keyFile = path.join(root, 'key.txt')
    writeFileSync(keyFile, `${Buffer.alloc(32, 1).toString('base64url')}\n`)
    const refused = orca(b, ['bot', 'import', sealed, '--key-file', keyFile])
    expect(refused.status, refused.text).not.toBe(0)
    expect(refused.text).toContain('the key is wrong, or the file is damaged')
    expect(orcaJson<{ bots: Bot[] }>(b, ['bot', 'list']).bots).toEqual([])
    writeFileSync(keyFile, `${key}\n`)
    const imported = orca(b, ['bot', 'import', sealed, '--key-file', keyFile])
    expect(imported.status, imported.text).toBe(0)
    testInfo.annotations.push({ type: 'import', description: imported.text })

    const environmentId = await page.evaluate(async (pairingCode) => {
      const added = await window.api.runtimeEnvironments.addFromPairingCode({
        name: 'host-b',
        pairingCode
      })
      window.__store!.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
      await window.__store!.getState().refreshRuntimeEnvironmentStatus(added.environment.id)
      return added.environment.id
    }, server.pairingUrl)
    const onB = caller(page, environmentId)
    // A paired window may look at B's bots, never at a file on B.
    await expect(onB('bots.import.look', { path: sealed })).rejects.toThrow('Run it there')
    const copy = (await onB<{ bots: Bot[] }>('bots.list', {})).bots.find(
      (bot) => bot.name === 'Atlas'
    )!
    const homeB = path.join(b.userData, 'bots', copy.folder)
    expect(readFileSync(path.join(homeB, 'memory', 'people.md'), 'utf8')).toContain('Kim likes tea')
    expect(readFileSync(path.join(homeB, 'picture.bin')).equals(picture)).toBe(true)
    expect(statSync(path.join(homeB, 'run.sh')).mode & 0o100).toBe(0o100)
    expect(existsSync(path.join(homeB, 'outside'))).toBe(false)
    const { automations } = await onB<{
      automations: { name: string; enabled: boolean; bot?: { botId: string } }[]
    }>('automation.list', {})
    expect(
      automations
        .filter((automation) => automation.bot?.botId === copy.id)
        .map(({ name, enabled }) => ({ name, enabled }))
    ).toEqual([{ name: 'Morning digest', enabled: false }])

    const { chats: chatsOnB } = await onB<{ chats: { home: boolean; closed: boolean }[] }>(
      'bots.chats',
      { botId: copy.id, all: true }
    )
    expect(chatsOnB.filter((entry) => !entry.home)).toEqual([
      expect.objectContaining({ closed: true })
    ])
    expect(transcript(b, closedChat.conversation)).toHaveLength(1)
    expect(transcript(b, lookRun.conversation)).toEqual([])

    // Its Home Chat goes on: the agent is resumed on the same conversation, whose file came along.
    expect(transcript(b, conversation)).toHaveLength(1)
    expect(copy.chatSessionId).toBeTruthy()
    const items = orcaJson<{ items: Item[] }>(
      b,
      ['bot', 'item', 'list', '--all'],
      copy.chatSessionId!
    ).items
    expect(items.map(({ title, status }) => ({ title, status }))).toEqual(
      expect.arrayContaining([
        { title: 'Still open', status: 'planned' },
        { title: 'Long finished', status: 'done' }
      ])
    )
    await say(onB, copy.chatSessionId!, 'What did I ask you to remember?')
    await expect
      .poll(() =>
        launchArgs(b).some((args) => args.some((arg) => arg.includes(conversation)))
          ? 'resumed'
          : ''
      )
      .toBe('resumed')

    // Everything without a key: the owner unticks the box, and any normal way of closing works.
    const openExport = async (): Promise<void> => {
      await page.evaluate((botId) => {
        const state = window.__store!.getState()
        state.openSettingsTarget({ pane: 'bots', repoId: null, sectionId: botId })
        state.openSettingsPage()
      }, atlas.id)
      await page.locator('[data-settings-page="computer"]').first().click()
      await page.getByRole('button', { name: 'Export…' }).click()
    }
    const runExport = async (): Promise<string> => {
      const before = readdirSync(exports)
      await pickNext(electronApp, exports)
      await page.getByRole('button', { name: 'Export to a folder…' }).click()
      await expect(page.getByRole('heading', { name: 'Atlas is exported' })).toBeVisible({
        timeout: 60_000
      })
      return path.join(
        exports,
        readdirSync(exports).find((name) => !before.includes(name))!
      )
    }
    const encrypt = page.getByRole('checkbox', { name: 'Encrypt the file with a key' })
    await openExport()
    await expect(encrypt).toBeChecked()
    await page.getByRole('radio', { name: 'The basics' }).click()
    await expect(encrypt).not.toBeChecked()
    await page.getByRole('radio', { name: 'Everything' }).click()
    await encrypt.click()
    await expect(encrypt).toHaveAccessibleDescription(/can read all chats and files/)
    const open = await runExport()
    expect(open).toMatch(/\.orcabot$/)
    expect(statSync(open).mode & 0o777).toBe(0o600)
    await expect(page.getByLabel('Key', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()

    // The basics with a key: the box ticked by hand stays ticked.
    await page.getByRole('button', { name: 'Export…' }).click()
    await page.getByRole('radio', { name: 'The basics' }).click()
    await encrypt.click()
    await page.getByRole('radio', { name: 'Everything' }).click()
    await page.getByRole('radio', { name: 'The basics' }).click()
    await expect(encrypt).toBeChecked()
    const basics = await runExport()
    const basicsKey = await page.getByLabel('Key', { exact: true }).inputValue()
    expect(readFileSync(basics).includes('Kim likes tea')).toBe(false)
    await page.getByRole('button', { name: 'Done' }).click()
    await page.evaluate(() => window.__store!.getState().closeSettingsPage())

    const damaged = path.join(root, 'damaged.orcabot')
    const bytes = readFileSync(open)
    bytes.writeUInt8(bytes.readUInt8(bytes.length >> 1) ^ 1, bytes.length >> 1)
    writeFileSync(damaged, bytes)
    const cut = orca(b, ['bot', 'import', damaged, '--name', 'Atlas open'])
    expect(cut.status, cut.text).not.toBe(0)
    expect(cut.text).toContain('damaged')
    const openIn = orca(b, ['bot', 'import', open, '--name', 'Atlas open'])
    expect(openIn.status, openIn.text).toBe(0)
    const noKey = orca(b, ['bot', 'import', basics, '--name', 'Atlas basics'])
    expect(noKey.status, noKey.text).not.toBe(0)
    expect(noKey.text).toContain('--key-file')
    const basicsKeyFile = path.join(root, 'basics-key.txt')
    writeFileSync(basicsKeyFile, `${basicsKey}\n`)
    const basicsIn = orca(b, [
      'bot',
      'import',
      basics,
      '--name',
      'Atlas basics',
      '--key-file',
      basicsKeyFile
    ])
    expect(basicsIn.status, basicsIn.text).toBe(0)
    const { bots: onServer } = await onB<{ bots: Bot[] }>('bots.list', {})
    for (const [name, carriesPicture] of [
      ['Atlas open', true],
      ['Atlas basics', false]
    ] as const) {
      const home = path.join(b.userData, 'bots', onServer.find((bot) => bot.name === name)!.folder)
      expect(readFileSync(path.join(home, 'memory', 'people.md'), 'utf8')).toContain(
        'Kim likes tea'
      )
      expect(existsSync(path.join(home, 'picture.bin'))).toBe(carriesPicture)
    }

    // The window asks no key for the file without one, and goes straight to the preview.
    await pickNext(electronApp, open)
    await page.locator('[data-bot-new-menu]').first().click()
    await page.getByRole('menuitem', { name: 'From an exported file…' }).click()
    await page.getByRole('button', { name: 'Choose file…' }).click()
    await expect(page.getByRole('heading', { name: 'Import Atlas?' })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()

    // Back again: B exports by command, A imports from New bot's menu under another name.
    const back = path.join(root, 'back.orcabot')
    const backKey = path.join(root, 'back-key.txt')
    await expect
      .poll(
        () =>
          orca(b, ['bot', 'export', 'Atlas', '--full', '--out', back, '--key-file', backKey]).text,
        { timeout: 60_000 }
      )
      .toContain('Exported everything')
    await pickNext(electronApp, back)
    await page.locator('[data-bot-new-menu]').first().click()
    await page.getByRole('menuitem', { name: 'From an exported file…' }).click()
    await page.getByRole('button', { name: 'Choose file…' }).click()
    const keyField = page.getByLabel('Key', { exact: true })
    await expect(keyField).toBeFocused()
    await keyField.fill('not the key')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText('the key is wrong')
    await expect(keyField).toBeFocused()
    await keyField.fill(readFileSync(backKey, 'utf8').trim())
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Import Atlas?' }).locator('span')).toBeFocused()
    // The conversations are still this computer's own Atlas's, so the preview says they stay behind.
    await expect(page.getByText('already continues it')).toHaveCount(2)
    await page.screenshot({ path: testInfo.outputPath('import-preview.png') })
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Another bot already has that name.')
    await page.getByLabel('Name', { exact: true }).fill('Atlas back')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 60_000 })
    const { bots: botsOnA } = await onA<{ bots: Bot[] }>('bots.list', {})
    expect(botsOnA.map((bot) => bot.name).sort()).toEqual(['Atlas', 'Atlas back'])
    expect(botsOnA.find((bot) => bot.id === atlas.id)).toMatchObject({ chatSessionId: chat })

    // B's copy is deleted and restored from the file: its chat comes back on the same conversation.
    await onB('bots.delete', { botId: copy.id, deleteFolder: true })
    const restored = orca(b, ['bot', 'import', sealed, '--key-file', keyFile])
    expect(restored.status, restored.text).toBe(0)
    expect(restored.text).toContain('Chats: 2')
    const again = (await onB<{ bots: Bot[] }>('bots.list', {})).bots.find(
      (bot) => bot.name === 'Atlas'
    )!
    const resumedBefore = launchArgs(b).length
    await say(onB, again.chatSessionId!, 'Are you back?')
    await expect
      .poll(
        () =>
          launchArgs(b)
            .slice(resumedBefore)
            .some((args) => args.some((arg) => arg.includes(conversation))),
        { timeout: 30_000 }
      )
      .toBe(true)

    // The plain export over one request's size, and a second import that keeps what changed here.
    for (let part = 0; part < 6; part += 1) {
      writeFileSync(path.join(homeA, 'memory', `part-${part}.md`), `${part} `.repeat(150_000))
    }
    const plain = path.join(root, 'atlas.json')
    const plainOut = orca(a, ['bot', 'export', 'Atlas', '--out', plain, '--max-file-size', '1m'])
    expect(plainOut.status, plainOut.text).toBe(0)
    expect(statSync(plain).size).toBeGreaterThan(1_048_576)
    const importPlain = () => orca(b, ['bot', 'import', plain, '--name', 'Atlas plain'])
    const first = importPlain()
    expect(first.status, first.text).toBe(0)
    const plainBot = (await onB<{ bots: Bot[] }>('bots.list', {})).bots.find(
      (bot) => bot.name === 'Atlas plain'
    )!
    const people = path.join(b.userData, 'bots', plainBot.folder, 'memory', 'people.md')
    expect(readFileSync(people, 'utf8')).toContain('Kim likes tea')
    writeFileSync(people, '- Kim likes coffee now\n')
    const second = importPlain()
    expect(second.status, second.text).toBe(0)
    expect(readFileSync(people, 'utf8')).toBe('- Kim likes coffee now\n')
    expect(second.text).toContain('kept as it is here')
  } finally {
    if (server) {
      await stopServeElectronAppForE2E(server.app).catch(() => undefined)
    }
    rmSync(root, { recursive: true, force: true })
  }
})
