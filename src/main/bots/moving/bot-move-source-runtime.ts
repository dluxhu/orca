// The old computer's side of a move, on this runtime: what it checks first, the mail it holds back,
// the allowance that lets the new bot ask, and the package it packs into the move's outbox.
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { Bot } from '../../../shared/bot-types'
import { botLinearWorkspaces, botSlackApps } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionIdleEdgeMailboxes } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { allowServer } from '../../runtime/orchestration/db/federation/paired-server-asks-store'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { botHomeFolder } from '../bot-home'
import { isBotOwnChat } from '../bot-own-chat'
import { botTurns } from '../bot-automation-sessions'
import { BOT_ITEMS_MIGRATIONS } from '../bot-items-schema'
import type { BotMoveSourceDeps } from './bot-move-flow'
import { readBotMoveHome } from './bot-move-home'
import { writeBotMovePackage, type BotMovePackageEntry } from './bot-move-package'
import { botMoveTranscriptPath, type BotMoveChats } from './bot-move-chats'
import { botMoveChecklist, type BotMoveFacts } from './bot-move-texts'

/** The row stores a package carries, at the schema version each is written in. */
export function botMoveRowSchemas(): Record<string, number> {
  return { items: BOT_ITEMS_MIGRATIONS.length, work: 1 }
}

export function botMoveFolder(moveId: string): string {
  return join(getProfileUserDataPath(), 'bot-moves', moveId)
}

export function botMoveSourceName(): string {
  return hostname().replace(/\.local$/, '') || 'another computer'
}

function botChats(runtime: OrcaRuntimeService, bot: Bot) {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return []
  }
  const db = runtime.getOrchestrationDb()
  return store
    .listRecords()
    .filter(
      (record) =>
        botOfHomeWorkspace([bot], record.location.workspaceId) !== null &&
        isBotOwnChat(record, db, store)
    )
}

async function unpushedWorkspace(folder: string): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(['status', '--porcelain', '--branch'], {
      cwd: folder
    })
    const [branch = '', ...changes] = stdout.split('\n').filter(Boolean)
    return changes.length > 0 || /\[ahead \d+/.test(branch) || !branch.includes('...')
  } catch {
    return true
  }
}

export async function readBotMoveFacts(
  runtime: OrcaRuntimeService,
  bot: Bot
): Promise<BotMoveFacts> {
  const home = await readBotMoveHome(botHomeFolder(bot)).catch(() => null)
  return {
    slackWorkspaces: botSlackApps(bot).length,
    linearWorkspaces: botLinearWorkspaces(bot).length,
    github: bot.github !== null,
    googleAccounts: bot.google === true,
    automations: (runtime.requireStore().listAutomations?.() ?? [])
      .filter((automation) => automation.bot?.botId === bot.id)
      .map((automation) => automation.name),
    workspaces: home?.workspaces ?? [],
    handedPairedWorkspaces: bot.handedPairedWorkspaces?.length ?? 0
  }
}

/** Home files and transcripts, without hashing: what the owner's card shows before they confirm. */
export async function estimateBotMoveBytes(runtime: OrcaRuntimeService, bot: Bot): Promise<number> {
  const home = await readBotMoveHome(botHomeFolder(bot))
  const files = home.entries.flatMap((entry) => entry.sourcePath ?? [])
  for (const chat of await readBotMoveTranscripts(runtime, bot)) {
    files.push(chat.path)
  }
  const sizes = await Promise.all(
    files.map((path) =>
      stat(path).then(
        (info) => info.size,
        () => 0
      )
    )
  )
  return sizes.reduce((total, size) => total + size, 0)
}

async function readBotMoveTranscripts(runtime: OrcaRuntimeService, bot: Bot) {
  const home = botHomeFolder(bot)
  const found: { sessionId: string; providerSessionId: string; path: string }[] = []
  for (const record of botChats(runtime, bot)) {
    const providerSessionId = record.providerHandleChain.at(-1)?.handle.nativeId
    // Claude's chats only, for now; another agent's start fresh on the new computer.
    if (record.provider !== 'claude' || !providerSessionId) {
      continue
    }
    const path = await resolveSessionFilePath('claude', providerSessionId, { cwd: home }).catch(
      () => null
    )
    if (path) {
      found.push({ sessionId: record.sessionId, providerSessionId, path })
    }
  }
  return found
}

/** Mail that waited for the old bot when its move started, as the package carries it. */
export const BotMoveHeldMailSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      handle: z.string(),
      id: z.string(),
      from: z.string(),
      subject: z.string(),
      body: z.string(),
      type: z.string(),
      at: z.string()
    })
  )
)
type HeldMail = z.infer<typeof BotMoveHeldMailSchema>[number]

function heldMailPath(moveId: string): string {
  return join(botMoveFolder(moveId), 'held-mail.json')
}

/** None when the move held none; an unreadable file fails, so mail marked delivered is never lost. */
async function readHeldMail(moveId: string): Promise<HeldMail[]> {
  const text = await readFile(heldMailPath(moveId), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  return text === null ? [] : BotMoveHeldMailSchema.parse(JSON.parse(text))
}

export function botMoveSourceDeps(runtime: OrcaRuntimeService): BotMoveSourceDeps {
  return {
    bot: (botId) => runtime.bots.list().find((bot) => bot.id === botId),
    update: (botId, edit) =>
      runtime.bots.update(botId, (bot) => {
        const { move, ...rest } = edit(bot)
        return { ...rest, ...(move !== undefined ? { move } : {}) }
      }),
    callPeer: async (server, method, params) => {
      const resolved = await runtime.resolveOrchestrationWorkerServer(server)
      return await runtime.callOrchestrationWorkerServer(
        resolved.environmentId,
        method,
        params,
        30_000
      )
    },
    notReady: async (bot, options) => {
      const blockers: string[] = []
      if (
        !options?.proposing &&
        botChats(runtime, bot).some((record) => botTurns.running(record.sessionId))
      ) {
        blockers.push(`${bot.name} is in the middle of a turn; try again once it ends.`)
      }
      const live = await runtime.botWork.moveStore().liveRows(bot.id)
      if (live.length > 0) {
        blockers.push(`${bot.name} still has ${live.length} job(s) running; let them finish first.`)
      }
      const home = await readBotMoveHome(botHomeFolder(bot))
      for (const folder of home.workspaces) {
        if (await unpushedWorkspace(join(botHomeFolder(bot), folder))) {
          blockers.push(`The workspace ${folder} has changes that aren't pushed; push them first.`)
        }
      }
      if (home.secrets.length > 0) {
        blockers.push(
          `These lines look like they hold a secret, which a move never carries; remove them first: ${home.secrets.join(', ')}.`
        )
      }
      return blockers
    },
    holdMail: async (bot, moveId) => {
      const db = runtime.getOrchestrationDb()
      const held: HeldMail[] = []
      for (const record of botChats(runtime, bot)) {
        for (const handle of structuredSessionIdleEdgeMailboxes(record.sessionId, () => db)) {
          const waiting = db.getUndeliveredUnreadMessages(handle)
          if (waiting.length === 0) {
            continue
          }
          held.push(
            ...waiting.map((message) => ({
              handle,
              id: message.id,
              from: message.from_handle,
              subject: message.subject,
              body: message.body,
              type: message.type,
              at: message.created_at
            }))
          )
        }
      }
      // Written before any is marked: a failed write leaves all of it waiting, as it was.
      await mkdir(botMoveFolder(moveId), { recursive: true, mode: 0o700 })
      await writeFile(heldMailPath(moveId), JSON.stringify(held), { mode: 0o600 })
      for (const handle of new Set(held.map((message) => message.handle))) {
        db.markAsDelivered(
          held.filter((message) => message.handle === handle).map((message) => message.id),
          handle
        )
      }
    },
    releaseMail: async (bot, moveId) => {
      const held = await readHeldMail(moveId)
      if (held.length > 0) {
        runtime.getOrchestrationDb().markAsUndelivered(held.map((message) => message.id))
      }
      const { releaseHeldBotMail } = await import('../bot-paused-mail')
      releaseHeldBotMail(runtime, bot)
    },
    allowPeerAsks: async (bot, server) => {
      const resolved = await runtime.resolveOrchestrationWorkerServer(server)
      allowServer(runtime.getOrchestrationDb(), {
        serverKey: resolved.peerFingerprint,
        botId: bot.id,
        environmentId: resolved.environmentId
      })
    },
    pack: async (bot, moveId) => {
      const homePath = botHomeFolder(bot)
      const home = await readBotMoveHome(homePath)
      if (home.secrets.length > 0) {
        throw new Error(`These lines look like they hold a secret: ${home.secrets.join(', ')}.`)
      }
      const transcripts = await readBotMoveTranscripts(runtime, bot)
      const chats: BotMoveChats = {
        oldHome: homePath,
        chats: transcripts.map((chat) => ({
          sessionId: chat.sessionId,
          providerSessionId: chat.providerSessionId,
          home: chat.sessionId === bot.chatSessionId
        }))
      }
      const facts = await readBotMoveFacts(runtime, bot)
      const target = bot.move?.peer ?? ''
      const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')
      const entries: BotMovePackageEntry[] = [
        {
          path: 'record/move.json',
          bytes: json({
            botId: bot.id,
            checklist: botMoveChecklist(facts, target),
            avatarUpload: bot.avatar?.startsWith('upload') === true
          })
        },
        { path: 'record/chats.json', bytes: json(chats) },
        { path: 'mail/held.json', bytes: json(await readHeldMail(moveId)) },
        {
          path: 'rows/items.json',
          bytes: json(await runtime.botItems.store().exportMoveRows(bot.id))
        },
        {
          path: 'rows/work.json',
          bytes: json(await runtime.botWork.moveStore().exportMoveRows(bot.id))
        },
        ...home.entries,
        ...transcripts.map((chat) => ({ path: botMoveTranscriptPath(chat), sourcePath: chat.path }))
      ]
      const name = `${bot.move?.peerBot ?? bot.name}`.replace(/[^A-Za-z0-9_-]+/g, '-') || 'bot'
      const written = await writeBotMovePackage({
        outputPath: join(botMoveFolder(moveId), 'outbox', `${name}.orcamove`),
        moveId,
        botName: bot.move?.peerBot ?? bot.name,
        rowSchemas: botMoveRowSchemas(),
        entries
      })
      return {
        path: join(botMoveFolder(moveId), 'outbox', `${name}.orcamove`),
        sha256: written.sha256,
        key: written.key,
        bytes: written.bytes
      }
    },
    newId: () => randomUUID(),
    now: () => Date.now()
  }
}
