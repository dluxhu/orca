// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { createElement as h, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { chatDraftHolds, createBotDraftHolds } from '@/components/bots/bot-draft-holds'
import {
  clearDraftMemoryForTests,
  installNativeChatDraftRecord
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { RenderRow } from '../worktree-list/listing/render-row'
import { DraftPencil, DraftRow } from './SidebarDraftPencil'
import { findDraftHeaders } from './project-draft-headers'
import type { DraftPlace } from './sidebar-draft-places'

const showBotItem = vi.hoisted(() => vi.fn())
vi.mock('@/components/bots/items/list/use-bot-items', () => ({
  botItemLastRead: () => null,
  showBotItem
}))

const bots = ['a', 'b'].map((id) => ({
  id: `local/${id}`,
  kind: 'bot' as const,
  bot: makeTestBot({ id, hostId: 'local', folderWorkspaceId: `home-${id}` }),
  home: makeFolderWorkspace({ id: `home-${id}` })
}))
const owner = { workspaceId: 'folder:home-a', executionHostId: 'local' as const }
const CHAT = 'agent-session:11111111-1111-4111-8111-111111111111'
const sessionOf = (scope: string) => scope.slice('agent-session:'.length)
const ITEM = (kind: string, rest = '') => `bot-item-${kind}:local\0a:item-1${rest}`

function setSetting(showSidebarDrafts: boolean): void {
  useAppStore.setState({ settings: { ...getDefaultSettings('/home'), showSidebarDrafts } })
}

function write(scope: string, text: string | null, images: { id: string; path: string }[] = []) {
  return act(async () =>
    installNativeChatDraftRecord(
      scope,
      text === null ? undefined : { text, images, savedAt: 1, ...(scope === CHAT ? { owner } : {}) }
    )
  )
}

const line = (name: string, holds: Parameters<typeof DraftRow>[0]['holds'], inside?: ReactNode) =>
  h(DraftRow, {
    key: name,
    holds,
    children: [h('i', { key: 'row', 'data-row': name }, h(DraftPencil)), inside]
  })

/** Bot a and its chat in a folder, bot b loose, as the section draws them. */
function sidebar({ folded = false, open = true, filtered = false, chat = true } = {}) {
  const folder = {
    kind: 'folder' as const,
    id: 'folder:f',
    folder: { id: 'f', name: 'F', icon: 'Layers', folded, keys: ['local/a'] },
    members: filtered ? [] : [bots[0]!]
  }
  const drawn = folded || filtered ? [bots[1]!] : bots
  const holds = createBotDraftHolds(bots, {
    homeWorkers: [{ workers: [] }, { workers: [] }],
    entries: drawn,
    rows: [folder, ...drawn],
    pinned: null
  })
  const views = [{ chat: { chatId: sessionOf(CHAT) }, all: [] }]
  return h(TooltipProvider, null, [
    line('folder', holds.row('folder:f')),
    ...drawn.map(({ id }) =>
      line(
        id,
        holds.row(id),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only the chat's id and its workspaces.
        id === 'local/a' && open && chat && line('chat', chatDraftHolds(views as never))
      )
    )
  ])
}

const marked = () =>
  [...document.querySelectorAll('[data-row]')]
    .filter((row) => row.querySelector('[aria-label="Unsent draft"]'))
    .map((row) => row.getAttribute('data-row'))

beforeEach(() => {
  setSetting(true)
  showBotItem.mockResolvedValue({ item: { chat: { id: sessionOf(CHAT) } } })
})
afterEach(() => {
  cleanup()
  clearDraftMemoryForTests()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('marks only the lowest visible row that leads to a draft', async () => {
  const view = render(sidebar())
  await write(CHAT, 'half a thought')
  expect(marked()).toEqual(['chat'])
  view.rerender(sidebar({ open: false }))
  expect(marked()).toEqual(['local/a'])
  view.rerender(sidebar({ folded: true }))
  expect(marked()).toEqual(['folder'])
  view.rerender(sidebar({ filtered: true }))
  expect(marked()).toEqual(['folder'])
  view.rerender(sidebar())
  expect(marked()).toEqual(['chat'])
})

it('counts words and attachments, not blanks, and clears with the draft', async () => {
  render(sidebar())
  await write(CHAT, ' \n ')
  expect(marked()).toEqual([])
  await write(CHAT, '', [{ id: 'i', path: '/tmp/i.png' }])
  expect(marked()).toEqual(['chat'])
  await write(CHAT, null)
  expect(marked()).toEqual([])
})

it('marks the chat that owns a task with a draft, else its bot', async () => {
  const view = render(sidebar())
  for (const [scope, text] of [
    [ITEM('comment'), 'note'],
    [ITEM('other', ':ask'), '{"v":1,"lines":[null,{"question":"q","words":"","checked":["x"]}]}'],
    [
      ITEM('answers', ':ask'),
      '{"v":2,"lines":[{"question":"q","words":"yes","images":[],"skills":[]}]}'
    ]
  ] as const) {
    await write(scope, text)
    expect(marked()).toEqual(['chat'])
    await write(scope, null)
    expect(marked()).toEqual([])
  }
  await write(ITEM('comment'), 'note')
  view.rerender(sidebar({ chat: false }))
  expect(marked()).toEqual(['local/a'])
  // What a comment replies to, and which lines were skipped, are not drafts.
  await write(ITEM('comment'), null)
  await write(`bot-item-reply:${ITEM('comment')}`, '{"bound":"x"}')
  await write(ITEM('skipped', ':ask'), '{"v":1,"lines":[true]}')
  expect(marked()).toEqual([])
})

it('marks the bot while its task cannot be read', async () => {
  showBotItem.mockRejectedValue(new Error('offline'))
  render(sidebar())
  await write(ITEM('comment'), 'note')
  expect(marked()).toEqual(['local/a'])
})

it('finds drafts kept before the sidebar opened, and reads nothing with the setting off', async () => {
  setSetting(false)
  await write(CHAT, 'kept')
  await write(ITEM('comment'), 'note')
  render(sidebar())
  expect(marked()).toEqual([])
  expect(showBotItem).not.toHaveBeenCalled()
  await act(async () => setSetting(true))
  expect(marked()).toEqual(['chat'])
})

it('marks the nearest Projects header over a workspace with no row', () => {
  const repo = { id: 'r', projectGroupId: 'inner' }
  const projects = {
    repos: [repo],
    folderWorkspaces: [],
    projectGroups: [
      { id: 'outer', parentGroupId: null },
      { id: 'inner', parentGroupId: 'outer' }
    ]
  }
  const drafts: DraftPlace[] = [{ scope: 's', workspaceId: 'r::/w', hostId: 'local' }]
  const host = { type: 'host-header', key: 'host', hostId: 'local' }
  const outer = { type: 'header', key: 'outer', projectGroup: { id: 'outer' } }
  const inner = { type: 'header', key: 'inner', projectGroup: { id: 'inner' } }
  const project = { type: 'header', key: 'r', repo }
  const status = { type: 'header', key: 'todo', worktreeIds: ['r::/w'] }
  const item = (id: string, more = {}) => ({
    type: 'item',
    worktree: { id, hostId: 'local' },
    ...more
  })
  const headers = (...rows: object[]) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rows and projects carry every field the lookup reads.
    [...findDraftHeaders(rows as RenderRow[], drafts, projects as never)]
  expect(headers(host, outer, inner, project, item('r::/w'))).toEqual([])
  expect(headers(host, outer, inner, project, item('r::/other'))).toEqual([project])
  expect(headers(host, outer, inner)).toEqual([inner])
  expect(headers(host, outer)).toEqual([outer])
  expect(headers(host)).toEqual([host])
  expect(headers(host, status)).toEqual([status])
  expect(headers({ ...host, hostId: 'ssh:x' })).toEqual([])
  const nested = { lineageCollapsed: true, lineageDescendantIdentities: ['local|r::/w'] }
  expect(headers(host, project, item('r::/parent', nested))).toEqual([])
})
