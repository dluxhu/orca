// Which drafts each row of the Bots section leads to: a bot's own chats, tasks and workers, and what a
// folded or filtered group hides.
import { createContext } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import {
  isDraftInIdentities,
  isDraftInWorkspace,
  type DraftPlace
} from '@/components/sidebar/drafts/sidebar-draft-places'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { BotSidebarChatView } from '../../../../shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import { findBotGroupRoom } from '../../../../shared/bots/groups/bot-group'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'

type Holds = (place: DraftPlace) => boolean
type Pinned = { folded: boolean; reached: readonly Entry[] }
type List = {
  homeWorkers: readonly { workers: readonly Worktree[] }[]
  entries: readonly Entry[]
  rows: readonly (Entry | FolderRow<Entry>)[]
  pinned: Pinned | null
}

/** Drafts in these workspaces or any nested under them, listed only once a draft asks. */
function workersHold(workers: readonly Worktree[]): Holds {
  let identities: Set<string> | null = null
  const list = (): Set<string> => {
    const found = new Set<string>()
    const children = selectSidebarChildrenByParentIdentity(
      useAppStore.getState(),
      readRuntimeStatuses()
    )
    const visit = (worktree: Worktree): void => {
      const identity = getWorktreeHostIdentity(worktree)
      if (!found.has(identity)) {
        found.add(identity)
        children.get(identity)?.forEach(visit)
      }
    }
    workers.forEach(visit)
    return found
  }
  return (place) =>
    workers.length > 0 &&
    place.workspaceId !== undefined &&
    isDraftInIdentities(place, (identities ??= list()))
}

/** Drafts in these chats, on their tasks, or in their workers' workspaces. */
export function chatDraftHolds(views: readonly BotSidebarChatView<Worktree>[]): Holds {
  const panes = new Set(views.map(({ chat }) => chatPaneKey(chat.chatId)))
  const inWorkers = workersHold(views.flatMap(({ all }) => all))
  return (place) => (place.pane !== undefined && panes.has(place.pane)) || inWorkers(place)
}

function entryHolds(entry: Entry, workers: readonly Worktree[]): Holds {
  const owner = entry.kind === 'bot' ? entry.bot : entry.group
  const home = folderWorkspaceKey(entry.home.id)
  const inWorkers = workersHold(workers)
  return (place) =>
    isDraftInWorkspace(place, home, owner.hostId) ||
    (entry.kind === 'bot'
      ? place.bot === botRefKey(entry.bot) || inWorkers(place)
      : place.room !== undefined && findBotGroupRoom([entry.group], place.room) !== null)
}

export function createBotDraftHolds(savedEntries: readonly Entry[], list: List) {
  const byId = new Map(
    savedEntries.map((entry, index) => [
      entry.id,
      entryHolds(entry, list.homeWorkers[index]?.workers ?? [])
    ])
  )
  const holdsAny =
    (ids: readonly string[]): Holds =>
    (place) =>
      ids.some((id) => byId.get(id)?.(place))
  const drawn = new Set(list.entries.map(({ id }) => id))
  const folders = list.rows.filter((row): row is FolderRow<Entry> => row.kind === 'folder')
  const all = [...byId.keys()]
  const pins = list.pinned?.folded ? list.pinned.reached.map(({ id }) => id) : []
  const led = new Set([...drawn, ...pins, ...folders.flatMap(({ folder }) => folder.keys)])
  return {
    /** A bot's or group's own row; a folder's, folded, for every bot in it, and open, for those a
     *  filter leaves out. A bot drawn elsewhere marks itself. */
    row: (id: string): Holds | null => {
      const folder = folders.find((row) => row.id === id)?.folder
      return folder
        ? holdsAny(folder.keys.filter((key) => !drawn.has(key) && !pins.includes(key)))
        : (byId.get(id) ?? null)
    },
    /** The folded Pinned header's. */
    pinned: holdsAny(pins),
    all: holdsAny(all),
    /** Bots a filter leaves out that sit in no folder. */
    unlisted: holdsAny(all.filter((id) => !led.has(id)))
  }
}

export const BotDraftHoldsContext = createContext<ReturnType<typeof createBotDraftHolds> | null>(
  null
)
