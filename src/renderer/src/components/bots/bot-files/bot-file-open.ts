// The export or import window that is open. It is mounted once, outside the page it was opened from: a
// closed sidebar or another window must not take away a key nobody has copied yet.
import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../../../shared/bot-types'

export type BotFileWindow = { kind: 'import' } | { kind: 'export'; bot: Bot }

let shown: BotFileWindow | null = null
const listeners = new Set<() => void>()

function publish(next: BotFileWindow | null): void {
  shown = next
  for (const listener of listeners) {
    listener()
  }
}

/** Opens New bot → From an exported file. */
export function openBotFileImport(): void {
  publish(shown ?? { kind: 'import' })
}

export function openBotFileExport(bot: Bot): void {
  publish(shown ?? { kind: 'export', bot })
}

export function closeBotFileWindow(): void {
  publish(null)
}

export function useBotFileWindow(): BotFileWindow | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => shown
  )
}
