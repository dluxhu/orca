// The pencil on a sidebar row with an unsent draft. Each row holds the drafts it leads to, and a row
// drawn inside another claims its own there, so only the lowest visible row shows the pencil.
import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore
} from 'react'
import { Pencil } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readDraftPlaces,
  readNoDraftPlaces,
  subscribeToDraftPlaces,
  type DraftPlace
} from './sidebar-draft-places'

const subscribeToNothing = () => () => undefined
const SEPARATOR = '\n'

export function useSidebarDraftsShown(): boolean {
  return useAppStoreKey('settings', (settings) => settings?.showSidebarDrafts === true)
}

/** The scopes of the drafts `holds` picks, as one string, so a row renders only when they change. */
function useHeldDrafts(holds: ((place: DraftPlace) => boolean) | null): string {
  const on = useSidebarDraftsShown() && holds !== null
  return useSyncExternalStore(on ? subscribeToDraftPlaces : subscribeToNothing, () =>
    (on ? readDraftPlaces() : readNoDraftPlaces())
      .filter((place) => holds?.(place))
      .map((place) => place.scope)
      .join(SEPARATOR)
  )
}

export function useHoldsDraft(holds: ((place: DraftPlace) => boolean) | null): boolean {
  return useHeldDrafts(holds) !== ''
}

function createDraftClaims() {
  const counts = new Map<string, number>()
  const listeners = new Set<() => void>()
  const add = (scopes: readonly string[], by: number): void => {
    for (const scope of scopes) {
      counts.set(scope, (counts.get(scope) ?? 0) + by)
    }
    listeners.forEach((listener) => listener())
  }
  return {
    claim(scopes: readonly string[]): () => void {
      add(scopes, 1)
      return () => add(scopes, -1)
    },
    holds: (scope: string): boolean => (counts.get(scope) ?? 0) > 0,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

type RowDrafts = { held: string; claims: ReturnType<typeof createDraftClaims> }
const RowDraftsContext = createContext<RowDrafts | null>(null)

/** A sidebar row and the rows drawn inside it. `shown` false: mounted but folded away. */
export function DraftRow({
  holds,
  shown = true,
  children
}: {
  holds: ((place: DraftPlace) => boolean) | null
  shown?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const outer = useContext(RowDraftsContext)?.claims
  const held = useHeldDrafts(holds)
  const [claims] = useState(createDraftClaims)
  // Before paint, so a pencil never shows on both rows.
  useLayoutEffect(
    () => (shown && held ? outer?.claim(held.split(SEPARATOR)) : undefined),
    [outer, held, shown]
  )
  const row = React.useMemo(() => ({ held, claims }), [held, claims])
  return <RowDraftsContext value={row}>{children}</RowDraftsContext>
}

/** The pencil of the `DraftRow` around it; nothing where no row is, or a row inside shows it. */
export function DraftPencil(props: { id?: string; className?: string }): React.JSX.Element | null {
  const row = useContext(RowDraftsContext)
  const claims = row?.claims
  const held = row?.held ?? ''
  const own = useSyncExternalStore(
    claims?.subscribe ?? subscribeToNothing,
    useCallback(
      () => held !== '' && held.split(SEPARATOR).some((scope) => !claims?.holds(scope)),
      [held, claims]
    )
  )
  return own ? <DraftPencilIcon {...props} /> : null
}

export function useDraftPencilLabel(): string {
  return useTranslate()('sidebar.drafts.unsent', 'Unsent draft')
}

export function DraftPencilIcon({
  id,
  className
}: {
  id?: string
  className?: string
}): React.JSX.Element {
  const label = useDraftPencilLabel()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          id={id}
          role="img"
          aria-label={label}
          data-sidebar-draft=""
          className={cn('inline-flex shrink-0 text-muted-foreground', className)}
        >
          <Pencil className="size-3" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
