import type { DraftRecord } from '../../../store/native-chat/drafts/native-chat-composer-draft-memory'

type Observer = (scope: string, draft: DraftRecord | undefined) => void
let observer: Observer | null = null

/** The sidebar's draft pencils hear every install and removal; null while no row listens. */
export function observeNativeChatDraftRecords(next: Observer | null): void {
  observer = next
}

export function noteNativeChatDraftRecord(scope: string, draft: DraftRecord | undefined): void {
  observer?.(scope, draft)
}
