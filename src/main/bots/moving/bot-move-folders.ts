import { hostname } from 'node:os'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

/** A move's own folder beside the profile: its outbox or inbox, its record, its held mail. */
export function botMoveFolder(moveId: string): string {
  return join(getProfileUserDataPath(), 'bot-moves', moveId)
}

export function botMoveSourceName(): string {
  return hostname().replace(/\.local$/, '') || 'another computer'
}
