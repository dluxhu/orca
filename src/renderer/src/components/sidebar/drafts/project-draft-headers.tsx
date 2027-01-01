// Which Projects headers lead to a draft whose workspace has no row: folded away, or left out by a
// filter. The list draws only the rows in view, so this reads the list's rows, not mounted ones.
import React, { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { lineageIdentities } from '#shared/sidebar-list/worktree-lineage-range'
import type { RenderRow } from '../worktree-list/listing/render-row'
import { DraftPencilIcon, useSidebarDraftsShown } from './SidebarDraftPencil'
import {
  isDraftInIdentities,
  isDraftInWorkspace,
  readDraftPlaces,
  readNoDraftPlaces,
  subscribeToDraftPlaces,
  type DraftPlace
} from './sidebar-draft-places'

const subscribeToNothing = () => () => undefined

type Projects = Pick<AppState, 'repos' | 'projectGroups' | 'folderWorkspaces'>

/** The drafts Projects leads to; the Bots section owns those in bots' homes and hidden workers. */
function projectsDrafts(drafts: readonly DraftPlace[]): readonly DraftPlace[] {
  if (drafts.length === 0) {
    return drafts
  }
  const homes = new Set<string>(
    [...readBots(), ...readBotGroups()].map((bot) => folderWorkspaceKey(bot.folderWorkspaceId))
  )
  const workers = readBotHiddenWorktreeIdentities(useAppStore.getState(), readRuntimeStatuses())
  return drafts.filter(
    (place) =>
      place.workspaceId !== undefined &&
      !homes.has(place.workspaceId) &&
      !isDraftInIdentities(place, workers)
  )
}

function useDraftPlaces(): readonly DraftPlace[] {
  const shown = useSidebarDraftsShown()
  return useSyncExternalStore(
    shown ? subscribeToDraftPlaces : subscribeToNothing,
    shown ? readDraftPlaces : readNoDraftPlaces
  )
}

/** On the folded Projects header. */
export function ProjectsSectionDraftPencil(): React.JSX.Element | null {
  const drafts = useDraftPlaces()
  const listed = useMemo(() => projectsDrafts(drafts), [drafts])
  return listed.length ? <DraftPencilIcon className="relative" /> : null
}

function rowShows(row: RenderRow, place: DraftPlace): boolean {
  if (row.type === 'pending-creation') {
    return row.creationId === place.creation
  }
  if (row.type !== 'item' && row.type !== 'folder-workspace') {
    return false
  }
  const own =
    row.type === 'item'
      ? isDraftInWorkspace(
          place,
          row.worktree.id,
          getWorktreeExecutionHostId(row.worktree, row.repo)
        )
      : isDraftInWorkspace(
          place,
          folderWorkspaceKey(row.folderWorkspace.id),
          row.folderWorkspace.executionHostId
        )
  // A folded card speaks for the workspaces nested under it.
  return (
    own ||
    (row.lineageCollapsed === true &&
      row.lineageDescendantIdentities !== undefined &&
      isDraftInIdentities(place, new Set(lineageIdentities(row.lineageDescendantIdentities))))
  )
}

/** The project groups a workspace sits in, outermost first. */
function groupPath(place: DraftPlace, projects: Projects): string[] {
  const folder = selectFolderWorkspaces(projects).find(
    ({ id }) => folderWorkspaceKey(id) === place.workspaceId
  )
  const repoId = getRepoIdFromWorktreeId(place.workspaceId ?? '')
  const path: string[] = []
  let id =
    folder?.projectGroupId ?? projects.repos.find((repo) => repo.id === repoId)?.projectGroupId
  while (id && !path.includes(id)) {
    path.unshift(id)
    id = projects.projectGroups.find((group) => group.id === id)?.parentGroupId
  }
  return path
}

const LISTS = 1000
const PROJECT = 500

/** How closely a header leads to the draft; 0 when it does not. */
function headerRank(row: RenderRow, place: DraftPlace, path: readonly string[]): number {
  if (row.type === 'host-header') {
    return row.hostId === place.hostId ? 1 : 0
  }
  if (row.type === 'project-window-marker') {
    return row.worktreeRefs.some((ref) => isDraftInWorkspace(place, ref.worktreeId, ref.hostId))
      ? LISTS
      : 0
  }
  if (row.type !== 'header' || (row.hostId && row.hostId !== place.hostId)) {
    return 0
  }
  const id = place.workspaceId!
  const byHost = row.hostWorktreeIds && [...row.hostWorktreeIds]
  if (
    byHost
      ? byHost.some(([hostId, ids]) => hostId === place.hostId && ids.includes(id))
      : row.worktreeIds?.includes(id)
  ) {
    return LISTS
  }
  const repoId = getRepoIdFromWorktreeId(id)
  if (row.repo) {
    const repos = [row.repo, ...(row.hostRepos?.values() ?? [])]
    return repos.some((repo) => repo.id === repoId) ? PROJECT : 0
  }
  return row.projectGroup?.id ? path.indexOf(row.projectGroup.id) + 2 || 0 : 0
}

/** The header nearest above each draft that has no row of its own. */
export function findDraftHeaders(
  rows: readonly RenderRow[],
  drafts: readonly DraftPlace[],
  projects: Projects
): ReadonlySet<RenderRow> {
  const headers = new Set<RenderRow>()
  for (const place of drafts) {
    if (rows.some((row) => rowShows(row, place))) {
      continue
    }
    const path = groupPath(place, projects)
    let nearest: RenderRow | null = null
    let best = 0
    for (const row of rows) {
      const rank = headerRank(row, place, path)
      if (rank > best) {
        best = rank
        nearest = row
      }
    }
    if (nearest) {
      headers.add(nearest)
    }
  }
  return headers
}

const NO_HEADERS: ReadonlySet<RenderRow> = new Set()
const HeadersContext = createContext(NO_HEADERS)

function readDraftHeaders(
  rows: readonly RenderRow[],
  drafts: readonly DraftPlace[]
): ReadonlySet<RenderRow> {
  const listed = projectsDrafts(drafts)
  return listed.length ? findDraftHeaders(rows, listed, useAppStore.getState()) : NO_HEADERS
}

export function ProjectDraftHeaders({
  rows,
  children
}: {
  rows: readonly RenderRow[]
  children: React.ReactNode
}): React.JSX.Element {
  const drafts = useDraftPlaces()
  const headers = useMemo(() => readDraftHeaders(rows, drafts), [rows, drafts])
  return <HeadersContext value={headers}>{children}</HeadersContext>
}

export function HeaderDraftPencil({
  row,
  id
}: {
  row: RenderRow
  id?: string
}): React.JSX.Element | null {
  return useContext(HeadersContext).has(row) ? <DraftPencilIcon id={id} /> : null
}
