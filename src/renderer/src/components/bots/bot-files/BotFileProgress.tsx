import { LoadingSpinner } from '@/components/ui/LoadingSpinner'

/** Always in the page, so its words are read out when they arrive; empty, it takes no room. */
export function BotFileProgress({ children }: { children: string | false }): React.JSX.Element {
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-[13px] text-muted-foreground empty:-mt-3"
    >
      {children && (
        <>
          <LoadingSpinner className="size-4" />
          {children}
        </>
      )}
    </p>
  )
}
