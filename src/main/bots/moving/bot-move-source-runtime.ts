// The old computer's side of a move, on this runtime: what it checks first, the mail it holds back,
// the allowance that lets the new bot ask, and the package it packs into the move's outbox.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { Bot } from '../../../shared/bot-types'
import { botLinearWorkspaces, botSlackApps } from '../../../shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredSessionIdleEdgeMailboxes } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import {
  allowServer,
  isServerAllowed,
  removeServerAllowance
} from '../../runtime/orchestration/db/federation/paired-server-asks-store'
import { botHomeFolder } from '../bot-home'
import { botTurns } from '../bot-automation-sessions'
import { BOT_ITEMS_MIGRATIONS } from '../bot-items-schema'
import type { BotMoveSourceDeps } from './bot-move-flow'
import { readBotMoveHome } from './bot-move-home'
import { botMoveFolder } from './bot-move-folders'
import {
  forgetSentPackage,
  readGrantedAllowance,
  readSentPackage,
  writeGrantedAllowance,
  writeSentPackage
} from './bot-move-sent-package'
import { botMoveBotChats, readBotMoveTranscripts } from './bot-move-source-chats'
import { writeBotMovePackage, type BotMovePackageEntry } from './bot-move-package'
import type { BotMoveChats } from './bot-move-chats'
import { botMoveChecklist, type BotMoveFacts } from './bot-move-texts'
import { botMoveRegistrationEntries, readBotMoveAutomations } from './bot-move-source-registrations'

/** The row stores a package carries, at the schema version each is written in. */
export function botMoveRowSchemas(): Record<string, number> {
  return { items: BOT_ITEMS_MIGRATIONS.length, work: 1 }
}

export { botMoveFolder } from './bot-move-folders'

export function botMoveSourceName(): string {
  return hostname().replace(/\.local$/, '') || 'another computer'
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
  const automations = readBotMoveAutomations(runtime, bot)
  return {
    slackWorkspaces: botSlackApps(bot).length,
    linearWorkspaces: botLinearWorkspaces(bot).length,
    github: bot.github !== null,
    googleAccounts: bot.google === true,
    automations: automations.eventNames,
    carriedAutomations: automations.carried.map((automation) => automation.name),
    workspaces: home?.workspaces ?? [],
    handedPairedWorkspaces: bot.handedPairedWorkspaces?.length ?? 0
  }
}

/** Home files and transcripts, without hashing: what the owner's card shows before they confirm. */
export async function estimateBotMoveBytes(runtime: OrcaRuntimeService, bot: Bot): Promise<number> {
  const home = await readBotMoveHome(botHomeFolder(bot))
  const files = home.entries.flatMap((entry) => entry.sourcePath ?? [])
  // A size estimate: a chat it can't read now counts as nothing, and Pack says why.
  for (const chat of await readBotMoveTranscripts(runtime, bot).catch(() => [])) {
    files.push(...chat.files.flatMap((file) => file.sourcePath ?? []))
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
        botMoveBotChats(runtime, bot).some((record) => botTurns.running(record.sessionId))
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
      for (const record of botMoveBotChats(runtime, bot)) {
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
    forgetPackage: (moveId) => forgetSentPackage(moveId),
    // Undone from what the move recorded, without the pairing: Cancel works even once it is gone.
    disallowPeerAsks: async (bot) => {
      const granted = await readGrantedAllowance(bot.move?.id ?? '')
      if (granted && !granted.allowedBefore) {
        removeServerAllowance(runtime.getOrchestrationDb(), granted.serverKey, bot.id)
      }
    },
    allowPeerAsks: async (bot, server) => {
      const resolved = await runtime.resolveOrchestrationWorkerServer(server)
      const db = runtime.getOrchestrationDb()
      // What the owner had before is what Cancel leaves.
      await writeGrantedAllowance(bot.move?.id ?? '', {
        serverKey: resolved.peerFingerprint,
        allowedBefore: isServerAllowed(db, resolved.peerFingerprint, bot.id)
      })
      allowServer(db, {
        serverKey: resolved.peerFingerprint,
        botId: bot.id,
        environmentId: resolved.environmentId
      })
    },
    pack: async (bot, moveId) => {
      // Already sent: offered again as it was, so a copy on its way still opens on arrival.
      // Packs run one at a time per bot, so a snapshot here is a stopped pack's: never kept.
      const snapshot = join(botMoveFolder(moveId), 'snapshot')
      await rm(snapshot, { recursive: true, force: true })
      const sent = await readSentPackage(moveId)
      if (sent) {
        return sent
      }
      try {
        return await packInto(snapshot)
      } finally {
        await rm(snapshot, { recursive: true, force: true })
      }
      async function packInto(snapshot: string) {
        const homePath = botHomeFolder(bot)
        const home = await readBotMoveHome(homePath, snapshot)
        if (home.secrets.length > 0) {
          throw new Error(`These lines look like they hold a secret: ${home.secrets.join(', ')}.`)
        }
        const transcripts = await readBotMoveTranscripts(runtime, bot)
        const chats: BotMoveChats = {
          oldHome: homePath,
          chats: transcripts.map(({ files: _files, ...chat }) => ({
            ...chat,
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
          ...botMoveRegistrationEntries(runtime, bot),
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
          ...transcripts.flatMap((chat) => chat.files),
          // An upload a move before already put in the home is in it once. Loaded here only: it
          // reaches the native-chat host, which stays out of the startup chunks.
          ...(
            await (
              await import('./bot-move-chat-journal-runtime')
            ).botMoveChatJournalEntries(transcripts.map((chat) => chat.sessionId))
          ).filter((entry) => !home.entries.some((own) => own.path === entry.path))
        ]
        const name = `${bot.move?.peerBot ?? bot.name}`.replace(/[^A-Za-z0-9_-]+/g, '-') || 'bot'
        const written = await writeBotMovePackage({
          outputPath: join(botMoveFolder(moveId), 'outbox', `${name}.orcamove`),
          moveId,
          botName: bot.move?.peerBot ?? bot.name,
          rowSchemas: botMoveRowSchemas(),
          entries
        })
        const package_ = {
          path: join(botMoveFolder(moveId), 'outbox', `${name}.orcamove`),
          sha256: written.sha256,
          key: written.key,
          bytes: written.bytes
        }
        await writeSentPackage(moveId, package_)
        return package_
      }
    },
    newId: () => randomUUID(),
    now: () => Date.now()
  }
}
