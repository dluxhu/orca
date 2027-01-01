// Two Orcas for the bot-move specs: this desktop, and a headless server it pairs to. Both agents are
// the repo's stream-json Claude stub, so no real agent or account is touched.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@stablyai/playwright-test'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import { getE2ECompletedOnboardingProfile } from '../../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { createElectronHomeIsolation } from '../../desktop/electron-fixtures/electron-home-isolation'

export type Bot = {
  id: string
  name: string
  paused: boolean
  folder: string
  folderWorkspaceId: string
  chatSessionId: string | null
  move?: { id: string; role: 'old' | 'moving'; step?: string; keep?: true }
}

/** A `claude` that runs the repo's stream-json stub, saving its conversations with `transcripts`. */
export function claudeStub(folder: string, transcripts = false): string {
  const script = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-claude-stub.cjs')
  const command = path.join(folder, 'claude')
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
  writeFileSync(
    command,
    `#!/bin/sh\n${transcripts ? 'export STUB_CLAUDE_TRANSCRIPT=1\n' : ''}exec ${quote(process.execPath)} ${quote(script)} ${quote(path.join(folder, 'launches.jsonl'))} "$@"\n`
  )
  chmodSync(command, 0o755)
  return command
}

export type Server = {
  app: ElectronApplication
  userDataDir: string
  env: Record<string, string>
  pairingUrl: string
  /** What the server wrote to its error output so far. */
  errors: () => string
}

/** Computer B: a headless server in its own isolated profile, its agent the stub. */
export async function startServer(root: string, stub: string, port: string): Promise<Server> {
  const userDataDir = mkdtempSync(path.join(root, 'host-b-'))
  const profile = getE2ECompletedOnboardingProfile()
  writeFileSync(
    path.join(userDataDir, 'orca-data.json'),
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
    userDataDir
  })
  const env = Object.fromEntries(
    Object.entries(isolation.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  return await launchServer(userDataDir, env, port)
}

/** The same computer B, started again with the profile, home and port it had. */
export async function restartServer(server: Server, port: string): Promise<Server> {
  await stopServeElectronAppForE2E(server.app)
  return await launchServer(server.userDataDir, server.env, port)
}

async function launchServer(
  userDataDir: string,
  env: Server['env'],
  port: string
): Promise<Server> {
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(path.join(process.cwd(), 'out', 'main', 'index.js'), false),
      '--serve',
      '--serve-json',
      '--serve-port',
      port,
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env
  })
  // A server that never says it is ready is stopped here, since the caller never gets it back.
  try {
    const stdout = app.process().stdout!
    let errors = ''
    app.process().stderr!.on('data', (chunk: Buffer) => {
      errors += chunk.toString('utf8')
    })
    let text = ''
    const pairingUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`host-b not ready: ${text}`)), 120_000)
      stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        const match = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)
        if (match) {
          clearTimeout(timer)
          resolve(match[1]!)
        }
      })
    })
    return { app, userDataDir, env, pairingUrl, errors: () => errors }
  } catch (error) {
    await stopServeElectronAppForE2E(app).catch(() => undefined)
    throw error
  }
}

/** A call on this desktop's own runtime, as its windows make it: the owner's. */
export async function local<T>(page: Page, method: string, params: unknown): Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose result it reads, as the CLI's typed calls do.
  return page.evaluate(
    async ({ method, params }) => {
      const response = await window.api.runtime.call({ method, params })
      if (!response.ok) {
        throw new Error(JSON.stringify(response.error))
      }
      return response.result
    },
    { method, params }
  ) as Promise<T>
}

/** A call on computer B over this desktop's pairing, as its windows make it. */
export async function onB<T>(
  page: Page,
  environmentId: string,
  method: string,
  params: unknown
): Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose result it reads, as the CLI's typed calls do.
  return page.evaluate(
    async ({ environmentId, method, params }) => {
      const response = await window.api.runtimeEnvironments.call({
        selector: environmentId,
        method,
        params
      })
      if (!response.ok) {
        throw new Error(JSON.stringify(response.error))
      }
      return response.result
    },
    { environmentId, method, params }
  ) as Promise<T>
}

/** Pairs this desktop to the server as `host-b`; its environment's id. */
export async function pairToHostB(page: Page, server: Server): Promise<string> {
  return await page.evaluate(async (pairingUrl) => {
    const added = await window.api.runtimeEnvironments.addFromPairingCode({
      name: 'host-b',
      pairingCode: pairingUrl
    })
    window.__store!.getState().setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
    await window.__store!.getState().refreshRuntimeEnvironmentStatus(added.environment.id)
    return added.environment.id
  }, server.pairingUrl)
}
