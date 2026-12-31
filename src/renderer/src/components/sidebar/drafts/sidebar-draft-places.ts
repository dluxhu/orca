// Where each unsent draft belongs, for the sidebar's pencils. Rows hear only of a draft that starts,
// ends or moves, so typing inside one re-renders nothing.
import { observeNativeChatDraftRecords } from '@/components/native-chat/drafts/native-chat-draft-record-observer'
import {
  records,
  resolveNativeChatComposerDraftOwner,
  type DraftRecord
} from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import {
  BOT_GROUP_DRAFT_SCOPE_PREFIX,
  isNativeChatEditDraft,
  parseDraftPane,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope
} from '@/components/native-chat/drafts/native-chat-draft-scope'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { createDraftItemChats } from './draft-item-chats'

export type DraftPlace = {
  readonly scope: string
  readonly workspaceId?: string
  readonly hostId?: string
  /** The chat or terminal pane it is written in; for a task, its owning chat once read. */
  readonly pane?: string
  /** `botRefKey` of the bot whose task it is on. */
  readonly bot?: string
  /** A group's room. */
  readonly room?: string
  /** A workspace still being created. */
  readonly creation?: string
}

const ITEM_SCOPE = /^bot-item-(comment|other|answers):([^\0]*\0[^:]+):([^:]+)(?::|$)/
const VISIBLE = /\S/

/** An ask's stored lines: words, checked options or images on any line are a draft. */
function itemLinesHoldDraft(text: string): boolean {
  try {
    const { lines } = JSON.parse(text)
    return lines.some(
      (line: { words?: string; checked?: unknown[]; images?: unknown[] } | null) =>
        VISIBLE.test(line?.words ?? '') || line?.checked?.length || line?.images?.length
    )
  } catch {
    // Older builds kept plain words.
    return VISIBLE.test(text)
  }
}

function holdsDraft(scope: string, draft: DraftRecord): boolean {
  if (isNativeChatEditDraft(scope)) {
    return false
  }
  const kind = ITEM_SCOPE.exec(scope)?.[1]
  if (scope.startsWith('bot-item-') && (!kind || kind !== 'comment')) {
    return kind !== undefined && itemLinesHoldDraft(draft.text)
  }
  return draft.images.length > 0 || VISIBLE.test(draft.text)
}

function placeOf(scope: string, draft: DraftRecord): DraftPlace {
  const item = ITEM_SCOPE.exec(scope)
  if (item) {
    return { scope, bot: item[2] }
  }
  if (scope.startsWith(BOT_GROUP_DRAFT_SCOPE_PREFIX)) {
    return { scope, room: scope.slice(BOT_GROUP_DRAFT_SCOPE_PREFIX.length) }
  }
  const owner = draft.owner ?? resolveNativeChatComposerDraftOwner(scope)
  const session = structuredAgentSessionIdOfDraftScope(scope)
  return {
    scope,
    workspaceId: owner?.workspaceId,
    hostId: owner?.executionHostId,
    pane: session ? chatPaneKey(session) : parseDraftPane(scope) ? scope : undefined,
    creation: pendingCreationId(scope)
  }
}

const NONE: readonly DraftPlace[] = []
const places = new Map<string, DraftPlace>()
const listeners = new Set<() => void>()
let snapshot = NONE
let queued = false

function publish(): void {
  if (queued) {
    return
  }
  queued = true
  // One publish per burst: a restart loads every draft at once.
  queueMicrotask(() => {
    queued = false
    snapshot = [...places.values()].flatMap((place) => {
      const item = ITEM_SCOPE.exec(place.scope)
      const pane = item ? itemChats.paneOf(item[2]!, item[3]!) : place.pane
      return pane === null ? [] : pane === place.pane ? [place] : [{ ...place, pane }]
    })
    listeners.forEach((listener) => listener())
  })
}

const itemChats = createDraftItemChats(publish)

function observe(scope: string, draft: DraftRecord | undefined): void {
  const before = places.get(scope)
  if (!draft || !holdsDraft(scope, draft)) {
    if (places.delete(scope)) {
      publish()
    }
    return
  }
  if (
    before &&
    (!draft.owner ||
      (draft.owner.workspaceId === before.workspaceId &&
        draft.owner.executionHostId === before.hostId))
  ) {
    return
  }
  places.set(scope, placeOf(scope, draft))
  publish()
}

/** Reads the drafts only while a row listens, so with the setting off nothing runs. */
export function subscribeToDraftPlaces(listener: () => void): () => void {
  if (listeners.size === 0) {
    records.forEach((draft, scope) => observe(scope, draft))
    observeNativeChatDraftRecords(observe)
    itemChats.start()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      observeNativeChatDraftRecords(null)
      itemChats.stop()
      places.clear()
      snapshot = NONE
    }
  }
}

export const readDraftPlaces = (): readonly DraftPlace[] => snapshot
export const readNoDraftPlaces = (): readonly DraftPlace[] => NONE

/** Whether the draft is written in this workspace; a row with no host of its own matches by id. */
export function isDraftInWorkspace(
  place: DraftPlace,
  id: string,
  hostId: string | null | undefined
): boolean {
  return !place.creation && place.workspaceId === id && (!hostId || hostId === place.hostId)
}

/** Whether `identities` (`getWorktreeHostIdentity`) names the draft's workspace. */
export function isDraftInIdentities(place: DraftPlace, identities: ReadonlySet<string>): boolean {
  return (
    !place.creation &&
    place.workspaceId !== undefined &&
    (identities.has(`${place.hostId ?? ''}|${place.workspaceId}`) ||
      identities.has(`|${place.workspaceId}`))
  )
}
