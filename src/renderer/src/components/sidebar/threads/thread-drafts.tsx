import type React from 'react'
import { DraftPencil, DraftRow } from '../drafts/SidebarDraftPencil'
import type { SidebarThread } from './thread-history'

type Lists = { threads?: readonly SidebarThread[]; doneThreads: readonly SidebarThread[] }

/** The pencil of a folded list of threads: the section's, or its Done part's. */
export function FoldedThreadsDraft({
  threads,
  doneThreads,
  closed
}: Lists & { closed?: Lists }): React.JSX.Element {
  return (
    <DraftRow
      holds={(place) =>
        [threads, doneThreads, closed?.threads, closed?.doneThreads].some((list) =>
          list?.some(({ paneKey }) => paneKey === place.pane)
        )
      }
    >
      <DraftPencil className="relative" />
    </DraftRow>
  )
}
