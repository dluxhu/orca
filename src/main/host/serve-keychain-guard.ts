import {
  describeKeychainUnavailable,
  probeMacosKeychainReachability
} from './macos-keychain-reachability'
import { withholdSafeStorage } from './safe-storage-availability'

type ServeKeychainGuardDeps = {
  platform?: NodeJS.Platform
  /** A mock keychain never prompts, so there is nothing to probe. */
  usesMockKeychain?: boolean
  probe?: typeof probeMacosKeychainReachability
  warn?: (message: string) => void
}

let guarded: Promise<void> | null = null

/**
 * Probe headless macOS keychains in a bounded child before secret access; desktop sessions can answer prompts (#25453).
 * One probe for each process: the first key read blocks this process while macOS asks, and a second
 * probe would then time out and withhold a key that the user just allowed.
 */
export function withholdUnreachableKeychainForServe(
  deps: ServeKeychainGuardDeps = {}
): Promise<void> {
  return (guarded ??= probeOnce(deps))
}

async function probeOnce(deps: ServeKeychainGuardDeps): Promise<void> {
  if ((deps.platform ?? process.platform) !== 'darwin' || deps.usesMockKeychain === true) {
    return
  }
  const reachability = await (deps.probe ?? probeMacosKeychainReachability)()
  if (reachability.kind !== 'unavailable') {
    return
  }
  const reason = describeKeychainUnavailable(reachability.reason)
  withholdSafeStorage(reason)
  ;(deps.warn ?? console.warn)(
    `[secrets] Secrets are unavailable for this run: ${reason}. Orca will not use the keychain until it restarts, so sealed settings such as a saved proxy URL are not applied. Start orca serve from a logged-in desktop session, or unlock the login keychain, to seal credentials.`
  )
}
