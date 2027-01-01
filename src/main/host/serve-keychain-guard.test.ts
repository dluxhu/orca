import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: {} }))

import type { KeychainReachability } from './macos-keychain-reachability'
import { safeStorageWithheldReason } from './safe-storage-availability'
import { withholdUnreachableKeychainForServe } from './serve-keychain-guard'

// A profile's serve has two callers: the ready handler, and the one that reads the key first. macOS
// can ask at that read, and the read blocks the process until the answer, so the time limit of a
// probe that is still open passes: Orca then ran without its saved secrets after "Always Allow".
it('keeps the key when the macOS question is open for longer than the probe may take', async () => {
  vi.useFakeTimers()
  const answered = (): Promise<KeychainReachability> =>
    new Promise((resolve) => {
      // ast-grep-ignore: test-no-real-time-wait -- runs on the fake clock.
      setTimeout(() => resolve({ kind: 'reachable' }), 10)
    })
  const timedOut = (): Promise<KeychainReachability> =>
    new Promise((resolve) => {
      // ast-grep-ignore: test-no-real-time-wait -- runs on the fake clock.
      setTimeout(() => resolve({ kind: 'unavailable', reason: 'timeout' }), 5_000)
    })
  const probe = vi.fn(timedOut).mockImplementationOnce(answered)
  const guard = (): Promise<void> =>
    withholdUnreachableKeychainForServe({ platform: 'darwin', probe, warn: () => {} })

  const both = Promise.all([guard(), guard()])
  await vi.advanceTimersByTimeAsync(54_000)
  await both

  expect(safeStorageWithheldReason()).toBeNull()
})
