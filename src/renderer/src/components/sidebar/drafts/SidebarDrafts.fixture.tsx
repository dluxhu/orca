import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { SidebarBotsSection } from '@/components/bots/sidebar/SidebarBotsSection'
import { BOT_FOLDER_KEY, notifyBotFolders } from '@/components/bots/folders/bot-folder-preference'
import { chat } from '@/components/bots/sidebar/rows/bot-sidebar-entry-fixture'
import type { BotFolder } from '@/components/bots/folders/bot-sidebar-folders'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import {
  clearDraftMemoryForTests,
  installNativeChatDraftRecord
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '#shared/bot-avatar'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { HostHeaderRow } from '#shared/sidebar-list/hosts/host-section-rows'
import { getLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import WorktreeCard from '../workspace-card/surface/WorktreeCard'
import { HostSectionHeader } from '../worktree-list/rows/HostSectionHeader'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../worktree-card-slot-fixture-seeds'
import { ProjectDraftHeaders } from './project-draft-headers'

const NOW = Date.now()
const settings = (showSidebarDrafts: boolean) => ({
  ...getDefaultSettings('/home/me'),
  showSidebarDrafts
})
const draft = (scope: string, workspaceId?: string): void =>
  installNativeChatDraftRecord(scope, {
    text: 'Not sent yet',
    images: [],
    savedAt: NOW,
    ...(workspaceId ? { owner: { workspaceId, executionHostId: 'local' } } : {})
  })

const bots = (
  [
    ['chief', 'Chief of staff', 'K2'],
    ['assistant', 'Personal assistant', 'H1'],
    ['design', 'Design review', 'F1'],
    ['launch', 'Launch posts', 'B1'],
    ['brand', 'Brand voice', 'H1']
  ] as const
).map(([id, name, avatar], sidebarOrder) =>
  makeTestBot({
    id,
    name,
    avatar: mascotAvatar(avatar),
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `chat-${id}`,
    sidebarOrder
  })
)
const folder = (name: string, emoji: string, folded: boolean, ids: string[]): BotFolder => ({
  id: name,
  name,
  icon: { type: 'emoji', emoji },
  folded,
  keys: ids.map((id) => `local/${id}`)
})

/** Drafts in a chat of the open bot, in a folded bot's task, and in a bot inside the folded folder. */
const botsWith = (shown: boolean) =>
  defineFixture({
    width: 280,
    store: {
      settings: settings(shown),
      folderWorkspaces: bots.map((bot) =>
        makeFolderWorkspace({
          id: bot.folderWorkspaceId,
          projectGroupId: 'bots',
          name: bot.name,
          folderPath: `/home/me/.orca/bots/${bot.id}`,
          isUnread: bot.id === 'assistant'
        })
      ),
      collapsedGroups: new Set(
        bots
          .filter(({ id }) => id !== 'chief')
          .map((bot) => getLineageGroupKey(folderWorkspaceKey(bot.folderWorkspaceId)))
      )
    },
    setup: () => {
      localStorage.setItem(
        BOT_FOLDER_KEY,
        JSON.stringify({
          folders: [
            folder('Product and design', '🎨', true, ['design']),
            folder('Marketing', '📣', false, ['launch', 'brand'])
          ],
          loose: []
        })
      )
      notifyBotFolders()
      stubBots(bots, undefined, {
        results: {
          'bots.list': { bots, needsYou: { design: 3, brand: 1 }, needsYouAt: NOW },
          'bots.chatTree': {
            chats: [
              chat('chat-chief', 'Home Chat', 'home', {}, { tab: true }),
              chat('chat-plan', 'Plan the quarter', 'side', {}, { tab: true }),
              chat('chat-notes', 'Meeting notes', 'side', {}, { tab: true, unread: true })
            ],
            workspaceChats: {}
          }
        }
      })
      clearDraftMemoryForTests()
      draft('agent-session:chat-plan', 'folder:fw-chief')
      draft('bot-item-comment:local\0assistant:item-1')
      draft('agent-session:chat-design', 'folder:fw-design')
      draft('agent-session:chat-brand', 'folder:fw-brand')
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex flex-col bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
          <SidebarBotsSection onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })

export const botsOff = botsWith(false)
export const botsOn = botsWith(true)

const seeds: WorkspaceSeed[] = [
  {
    id: 'repo-orca::/checkout',
    name: 'checkout-flow',
    agents: [
      { agentType: 'claude', state: 'done', minutesAgo: 12, prompt: 'Review the coupon form' },
      { agentType: 'codex', state: 'working', minutesAgo: 3, prompt: 'Fix the totals row' }
    ]
  },
  { id: 'repo-orca::/release', name: 'release-notes', agents: [] },
  { id: 'repo-orca::/search', name: 'search-index', agents: [], manualUnread: true }
]
const host: HostHeaderRow = {
  type: 'host-header',
  key: 'host:runtime:studio',
  hostId: 'runtime:studio',
  kind: 'runtime',
  label: 'Studio server',
  detail: 'Orca server',
  health: 'available',
  collapsed: true,
  count: 4
}

/** Drafts in an agent's own row, in a workspace with no agent row, and behind the folded server. */
const workspacesWith = (shown: boolean) =>
  defineFixture({
    width: 280,
    store: { settings: settings(shown), repos: [FIXTURE_REPO] },
    setup: () => {
      seedWorkspaces(seeds, NOW)
      clearDraftMemoryForTests()
      draft('repo-orca::/checkout-tab-0:00000000-0000-4000-8000-000000000000', seeds[0]!.id)
      draft('agent-session:release', seeds[1]!.id)
      installNativeChatDraftRecord('agent-session:remote', {
        text: 'Not sent yet',
        images: [],
        savedAt: NOW,
        owner: { workspaceId: 'repo-far::/api', executionHostId: 'runtime:studio' }
      })
    },
    render: () => (
      <div className="flex flex-col gap-1 bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
        <ProjectDraftHeaders rows={[host]}>
          <HostSectionHeader row={host} onToggle={() => undefined} />
        </ProjectDraftHeaders>
        {seeds.map((seed) => (
          <WorktreeCard
            key={seed.id}
            worktree={makeWorktree(seed, NOW)}
            repo={FIXTURE_REPO}
            isActive={false}
            hideRepoBadge
          />
        ))}
      </div>
    )
  })

export const workspacesOff = workspacesWith(false)
export const workspacesOn = workspacesWith(true)
