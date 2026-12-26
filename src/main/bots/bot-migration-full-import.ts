// `orca bot import` of a full export: opens the file beside the profile, checks every record,
// then makes the bot, its home, chats, items, work records and (paused) automations. Each step adds
// how to take it back, so an import that fails leaves nothing behind.
import { randomUUID } from 'node:crypto'
import { appendFile, chmod, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOT_AVATAR_FILE,
  isSettableBotAvatar,
  isUploadAvatar,
  MAX_BOT_AVATAR_BYTES
} from '../../shared/bot-avatar'
import { botLookAround } from '../../shared/bots/bot-look-around'
import type { BotFullImportReport } from '../../shared/bots/bot-migration-full'
import { copyPath } from '../../shared/copy-path'
import { errorMessage } from '../../shared/errors/error-message'
import type { BotController } from './bot-controller'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from './bot-home'
import {
  bringFullImportChat,
  ConversationAlreadyHere,
  takeBackBotImport,
  type BotFullImportChatDeps,
  type BotImportUndo
} from './bot-migration-full-chat'
import { fullExportAutomationProblem, fullExportChatProblem } from './bot-migration-full-check'
import { withOpenedFullExport } from './bot-migration-full-open'
import { countBotItemRows, type BotFullExportRecord } from './bot-migration-full-record'
import { botMoveAutomationInput, type BotMoveAutomation } from './moving/bot-move-automations'
import type { BotMoveChat } from './moving/bot-move-chats'
import { BOT_MOVE_GENERATED_HOME_FILES } from './moving/bot-move-home'
import type { BotMoveLookAround } from './moving/bot-move-look-around'
import { writeBotMoveNumbersNote } from './moving/bot-move-numbers-note'
import { botMovePackageRoleOf, type BotMovePackageManifest } from './moving/bot-move-package'
import { botMoveNewRowIds } from './moving/bot-move-row-ids'
import type { BotMoveItemRows, BotMoveRekey, BotMoveRow } from './moving/bot-move-rows'

type MaybePromise<T> = T | Promise<T>
type AutomationInput = ReturnType<typeof botMoveAutomationInput>

export type BotFullImportDeps = {
  bots: Pick<
    BotController,
    'create' | 'update' | 'endFirstRun' | 'setAvatarImage' | 'setHome' | 'delete'
  >
  botsRoot: () => string
  /** A private folder on this profile where a file is opened, one new folder per import. */
  stagingRoot: string
  items: () => {
    importMoveRows: (
      rows: BotMoveItemRows,
      rekey: BotMoveRekey
    ) => MaybePromise<Record<number, number>>
    dropMoveRows: (uids: string[]) => MaybePromise<void>
  }
  work: () => {
    importMoveRows: (rows: BotMoveRow[], rekey: BotMoveRekey) => MaybePromise<void>
    dropMoveRows: (ids: string[]) => MaybePromise<void>
  }
  createAutomation: (input: AutomationInput) => Promise<{ id: string }>
  layLookAround: (botId: string, carried: BotMoveLookAround) => void
  chats: BotFullImportChatDeps
}

function chatLabel(chat: BotMoveChat): string {
  return chat.home ? 'Home Chat' : `Chat ${chat.sessionId}`
}

function reasonOf(error: unknown): string {
  const text = errorMessage(error)
  return text === 'bot-move-rows-scope' ? 'The file holds items of another bot.' : text
}

/** Makes one automation again, turned off. Where its results can't go from here, they go to its
 *  chat; one that still can't be made is named. */
async function makeAutomation(
  deps: BotFullImportDeps,
  automation: BotMoveAutomation,
  to: Parameters<typeof botMoveAutomationInput>[1],
  leftOut: string[]
): Promise<string | null> {
  try {
    return (await deps.createAutomation(botMoveAutomationInput(automation, to))).id
  } catch (error) {
    const why = reasonOf(error)
    const inChat = botMoveAutomationInput({ ...automation, resultsTo: 'chat' }, to)
    const made = await deps.createAutomation(inChat).catch(() => null)
    leftOut.push(
      made
        ? `Where automation "${automation.name}" sends its results: they go to its chat now (${why})`
        : `Automation "${automation.name}": ${why}`
    )
    return made?.id ?? null
  }
}

const chatlessAutomation = (name: string) =>
  `The chat automation "${name}" runs in: it uses the Home Chat now`

/** An item's link to an automation follows it to its new id; to one that stayed behind, it goes. */
function relinked(
  links: BotMoveRow[],
  automationIds: ReadonlyMap<string, string>,
  leftOut: string[]
): BotMoveRow[] {
  const kept = links.flatMap((link) => {
    const ref = link.kind === 'automation' ? automationIds.get(String(link.ref)) : link.ref
    return ref === undefined ? [] : [{ ...link, ref }]
  })
  if (kept.length < links.length) {
    leftOut.push(`Links of items to automations that stay behind (${links.length - kept.length})`)
  }
  return kept
}

/** The carried home, but Orca's own files, which are written again from the new bot's record. */
async function layHome(
  staging: string,
  home: string,
  manifest: BotMovePackageManifest,
  record: BotFullExportRecord
): Promise<void> {
  const carried = new Set(
    manifest.files.flatMap((file) =>
      file.role === 'home' ? [file.path.slice('home/'.length)] : []
    )
  )
  for (const name of BOT_MOVE_GENERATED_HOME_FILES) {
    await rm(join(staging, 'home', name), { recursive: true, force: true })
    carried.delete(name)
  }
  if (carried.size > 0) {
    await copyPath(join(staging, 'home'), home, { recursive: true, force: true })
  }
  for (const folder of record.emptyFolders) {
    if (botMovePackageRoleOf(`home/${folder}`) === 'home') {
      // Nothing is lost with an empty folder, so one that can't be made stops nothing.
      await mkdir(join(home, ...folder.split('/')), { recursive: true }).catch(() => undefined)
    }
  }
  if (process.platform !== 'win32') {
    for (const path of record.executables.filter((entry) => carried.has(entry))) {
      await chmod(join(home, ...path.split('/')), 0o755)
    }
  }
}

/** Makes the bot again from a full export, or with `dryRun` says what would come in. */
export async function importFullBot(
  deps: BotFullImportDeps,
  input: { path: string; key?: string; name?: string; dryRun?: boolean }
): Promise<BotFullImportReport> {
  return withOpenedFullExport(deps.stagingRoot, input, async (staging, manifest, records) => {
    const { record, chats, automations, lookAround, items, work } = records
    const { bot: from, source, notes } = record
    const leftOut = [
      ...notes.leftOut,
      ...(botLookAround(from).on ? ['Look Around: it is off now, turn it on again'] : [])
    ]
    const toBring: BotMoveChat[] = []
    for (const chat of chats.chats) {
      const problem = await fullExportChatProblem(chat, { agent: from.agent, staging, manifest })
      if (problem) {
        leftOut.push(`${chatLabel(chat)}: ${problem}`)
      } else if (await deps.chats.heldElsewhere(chat)) {
        leftOut.push(`${chatLabel(chat)}: another chat on this computer already continues it`)
      } else {
        toBring.push(chat)
      }
    }
    const refusedAutomations = new Set<BotMoveAutomation>()
    for (const automation of automations) {
      const problem = fullExportAutomationProblem(automation, from)
      if (problem) {
        refusedAutomations.add(automation)
        leftOut.push(`Automation "${automation.name}": ${problem}`)
      }
    }
    const carriedAutomations = automations.filter((entry) => !refusedAutomations.has(entry))
    const bringing = new Set(toBring.map((chat) => chat.sessionId))
    leftOut.push(
      ...carriedAutomations.flatMap(({ name, chatSessionId }) =>
        chatSessionId && !bringing.has(chatSessionId) ? [chatlessAutomation(name)] : []
      )
    )
    const report: BotFullImportReport = {
      dryRun: input.dryRun === true,
      source,
      exportedAt: record.exportedAt,
      bot: { id: null, name: input.name?.trim() || from.name, agent: from.agent, folder: null },
      files: manifest.files.filter((file) => file.role === 'home').length,
      chats: toBring.length,
      ...countBotItemRows(items.items),
      workRecords: work.length,
      automations: carriedAutomations.map((automation) => automation.name),
      ...notes,
      leftOut
    }
    if (input.dryRun) {
      return report
    }

    const importId = randomUUID()
    // Outside the undo: a refused name keeps its own words, and nothing was made yet.
    const bot = await deps.bots.create({
      name: report.bot.name,
      agent: from.agent,
      ...(from.launch ? { launch: from.launch } : {}),
      ...(from.permissionMode ? { permissionMode: from.permissionMode } : {}),
      ...(isSettableBotAvatar(from.avatar) ? { avatar: from.avatar } : {}),
      ...(from.avatarColor ? { avatarColor: from.avatarColor } : {}),
      ...(from.avatarOutfit ? { avatarOutfit: from.avatarOutfit } : {})
    })
    const undo: BotImportUndo[] = [() => deps.bots.delete({ botId: bot.id, deleteFolder: true })]
    try {
      // Its soul and memory come in the file, so first-run setup never runs.
      await deps.bots.endFirstRun(bot.id)
      const home = botHomeFolder(bot, deps.botsRoot())
      await layHome(staging, home, manifest, record)
      const made = await deps.bots.update(bot.id, {
        members: from.members,
        notifications: from.notifications,
        // Off, as the automations are: the old bot may still be working.
        lookAround: { ...botLookAround(from), on: false },
        ...(from.tidyUp ? { tidyUp: from.tidyUp } : {}),
        ...(from.itemsStale !== undefined ? { itemsStale: from.itemsStale } : {})
      })
      await writeBotHome(localBotHomeFilesystem, home, made)
      if (isUploadAvatar(from.avatar)) {
        const at = join(home, BOT_AVATAR_FILE)
        const size = (await stat(at).catch(() => null))?.size
        if (size && size > MAX_BOT_AVATAR_BYTES) {
          leftOut.push('Its picture: it is over 2 MB')
        } else if (size) {
          const picture = await readFile(at)
          await deps.bots
            .setAvatarImage(bot.id, picture)
            .catch((error: unknown) => leftOut.push(`Its picture: ${reasonOf(error)}`))
        }
      }

      const ids: Record<string, string> = { [from.id]: bot.id }
      const refused: string[] = []
      let homeChat: string | null = null
      for (const chat of toBring) {
        try {
          const brought = await bringFullImportChat(deps.chats, chat, {
            bot: made,
            home,
            staging,
            oldHome: chats.oldHome,
            source,
            importId
          })
          undo.push(...brought.undo)
          ids[chat.sessionId] = brought.sessionId
          homeChat = chat.home ? brought.sessionId : homeChat
        } catch (error) {
          const kept = error instanceof ConversationAlreadyHere ? leftOut : refused
          kept.push(`${chatLabel(chat)}: ${reasonOf(error)}`)
        }
      }
      // One odd conversation is named and left; none at all means this computer can't run the agent.
      if (toBring.length > 0 && refused.length === toBring.length) {
        throw new Error(`None of the bot's chats could be opened here. ${refused[0]}`)
      }
      leftOut.push(...refused)
      report.chats = Object.keys(ids).length - 1
      if (homeChat) {
        await deps.bots.setHome(bot.id, 'owner', { sessionId: homeChat, agent: from.agent })
      }
      const fallbackChatId = homeChat ?? (await deps.chats.ensureHome(made))

      const newIds = botMoveNewRowIds(items.items, work)
      const rekey = { ids, fallbackChatId, newIds, ownerBotId: from.id }
      undo.push(async () => deps.work().dropMoveRows(work.map((row) => newIds[String(row.id)]!)))
      await deps.work().importMoveRows(work, rekey)
      // Before the items, which link to them. Deleting the bot deletes its automations too.
      const automationIds = new Map<string, string>()
      report.automations = []
      for (const [index, automation] of automations.entries()) {
        if (refusedAutomations.has(automation)) {
          continue
        }
        const id = await makeAutomation(
          deps,
          automation,
          { bot: made, moveId: importId, index, chatIds: ids },
          leftOut
        )
        const oldChat = automation.chatSessionId
        if (oldChat && bringing.has(oldChat) && !ids[oldChat]) {
          leftOut.push(chatlessAutomation(automation.name))
        }
        if (id) {
          automationIds.set(record.automationIds[index] ?? '', id)
          report.automations.push(automation.name)
        }
      }
      undo.push(async () =>
        deps.items().dropMoveRows(items.items.map((item) => newIds[String(item.uid)]!))
      )
      const numbers = await deps
        .items()
        .importMoveRows({ ...items, links: relinked(items.links, automationIds, leftOut) }, rekey)
      const note = await writeBotMoveNumbersNote(home, { source, at: new Date(), numbers })
      if (note) {
        await appendFile(
          join(home, 'MEMORY.md'),
          `\n- My items have new numbers since I was imported from ${source}: see ${note}.\n`
        )
      }
      deps.layLookAround(bot.id, lookAround)
      report.bot = { ...report.bot, id: bot.id, name: made.name, folder: made.folder }
      return report
    } catch (error) {
      const why = reasonOf(error)
      const failed = await takeBackBotImport(undo)
      throw new Error(
        failed.length > 0
          ? `${why} Some of the import could not be taken back: ${failed.join('; ')}`
          : `${why} Nothing was imported.`,
        { cause: error }
      )
    }
  })
}
