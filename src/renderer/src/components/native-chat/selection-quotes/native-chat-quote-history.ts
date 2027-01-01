import { useAppStore } from '@/store'
import { findLinkSourceTab } from '@/lib/links/placement/link-open-intent'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  appendHistoryEntry,
  historyEntryWorkspace,
  historyEntryWorkspaceId
} from '@/store/slices/ui/workspace-navigation-history'
import { workspaceHistoryEntry } from '@/store/slices/ui/workspace-navigation-workspace-entry'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { NativeChatFileLinkContext } from '../links/actions/native-chat-file-link-context'
import { nativeChatMessageReveals } from './use-native-chat-quote-jump'
import {
  hasChatTab,
  type WorktreeNavHistoryChatQuoteEntry
} from '@/store/slices/ui/workspace-navigation-history-chat-place'

const MESSAGE = '[data-native-chat-message-id]'
const CHIP = '[data-native-chat-sent-quote]'
// True while Forward clicks a chip again: that jump is in the history already.
let replaying = false
const NO_RECORD = (): void => {}

/**
 * Reads the chip's place at the click. The returned function adds that place and its source to
 * Back and Forward; the jump calls it once it shows its source. A replay from Forward adds nothing.
 */
export function nativeChatQuoteJumpRecorder(
  chip: HTMLElement,
  owner: NativeChatFileLinkContext | null
): () => void {
  if (replaying || !owner?.sourceTabId) {
    return NO_RECORD
  }
  const message = chip.closest(MESSAGE)
  const messageId = message?.getAttribute('data-native-chat-message-id')
  const tab = findLinkSourceTab(
    useAppStore.getState().unifiedTabsByWorktree[owner.worktreeId] ?? [],
    owner.sourceTabId
  )
  if (!message || !messageId || !tab) {
    return NO_RECORD
  }
  const place = {
    kind: 'native-chat-quote',
    worktreeId: owner.worktreeId,
    tabId: tab.id,
    messageId,
    chip: [...message.querySelectorAll(CHIP)].indexOf(chip)
  } as const
  return () =>
    useAppStore.setState((state) => {
      // The chip's place replaces the entry of its own workspace, so Back has no step that shows the same view.
      const current = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
      const here = historyEntryWorkspaceId(current) === owner.worktreeId
      const from =
        here && typeof current === 'string'
          ? { ...state, worktreeNavHistoryIndex: state.worktreeNavHistoryIndex - 1 }
          : state
      const workspace =
        (here && historyEntryWorkspace(current)) ||
        workspaceHistoryEntry(
          state,
          owner.worktreeId,
          getKnownExecutionHostIdForWorktree(state, owner.worktreeId)
        )
      return appendHistoryEntry(appendHistoryEntry(from, { ...place, workspace, at: 'chip' }), {
        ...place,
        workspace,
        at: 'source'
      })
    })
}

function showChip(scroller: HTMLElement, place: WorktreeNavHistoryChatQuoteEntry): void {
  const chip = scroller
    .querySelector(`[data-native-chat-message-id="${CSS.escape(place.messageId)}"]`)
    ?.querySelectorAll<HTMLElement>(CHIP)[place.chip]
  if (place.at === 'chip') {
    chip?.focus()
    return
  }
  replaying = true
  try {
    chip?.click()
  } finally {
    replaying = false
  }
}

/** Shows a chat place from Back or Forward: focuses the chip, or jumps from the chip to its source again. */
export function showNativeChatQuotePlace(place: WorktreeNavHistoryChatQuoteEntry): void {
  const isCurrent = beginLinkOpenRequest()
  const state = useAppStore.getState()
  // A closed chat leaves only its workspace, which the caller opened.
  if (!hasChatTab(place, state)) {
    return
  }
  state.activateTab(place.tabId, { worktreeId: place.worktreeId })
  // shortcut: a transcript that is not drawn on the next frame does not scroll; wait for its rows if a chat in another workspace needs it.
  requestAnimationFrame(() => {
    for (const reveal of nativeChatMessageReveals) {
      if (
        !isCurrent() ||
        reveal(
          place.messageId,
          (scroller) => {
            showChip(scroller, place)
            return true
          },
          isCurrent
        )
      ) {
        return
      }
    }
  })
}
