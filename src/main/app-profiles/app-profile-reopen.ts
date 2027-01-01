// What an update closes opens again after it. ShipIt starts nothing, because the default app is a
// supervised serve, and the supervisor starts only the serve. See docs/fork/profiles-design.md,
// section 7.
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { AppProfileRow } from '../../shared/app-profiles/app-profile-rules'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { hasFullTrustWindow } from '../window/app-window-registry'
import { openWindowWhenServing } from './app-profile-serve-restart'
import { readAppProfilesState } from './profile-manager'
import { changeProfileServe } from './profile-manager-serve'
import { openApp } from './profile-manager-window'

const reopenNote = lazyZodSchema(() =>
  z.object({
    /** The default app showed a window. */
    window: z.boolean(),
    profiles: z.array(z.object({ id: z.string(), window: z.boolean() }))
  })
)
type ReopenNote = z.infer<typeof reopenNote>

const notePath = (): string => join(getCanonicalUserDataPath(), 'reopen-after-update.json')

/** Just before an install: what it closes. `closed`: the profile apps, as they were before. */
export async function noteForReopen(closed: readonly AppProfileRow[]): Promise<void> {
  const note: ReopenNote = {
    window: hasFullTrustWindow(),
    profiles: closed.map(({ id, state }) => ({ id, window: state === 'running' }))
  }
  await writeFile(notePath(), JSON.stringify(note)).catch((error: unknown) =>
    console.warn('[profiles] could not note the apps to open after the update:', error)
  )
}

/** Removes the note before anything opens, so that it never works twice. */
async function takeNote(): Promise<ReopenNote | null> {
  try {
    const raw = await readFile(notePath(), 'utf8')
    await rm(notePath())
    return reopenNote.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

async function reopenProfiles(note: ReopenNote | null): Promise<void> {
  if (!note?.profiles.length) {
    return
  }
  const { rows } = await readAppProfilesState()
  for (const { id, window } of note.profiles) {
    const row = rows.find((candidate) => candidate.id === id)
    if (row?.state !== 'stopped') {
      continue
    }
    if (window) {
      openApp(row.appPath)
    } else {
      await changeProfileServe({ kind: 'start', id }, rows)
    }
  }
}

/**
 * At each start of the default app's own serve. Only the start after an update opens anything; any
 * other start drops a note that is left over.
 */
export async function reopenAfterUpdate(afterUpdate: Promise<boolean>): Promise<void> {
  const note = await takeNote()
  if (!(await afterUpdate)) {
    return
  }
  // Without a note, a version up to 1.4.323-dlux.4 installed this update: its window counts as open.
  if (note?.window !== false) {
    openWindowWhenServing('', process.ppid)
  }
  await reopenProfiles(note)
}

/** The install did not happen, and this app runs on: the profile apps it closed open again now. */
export async function reopenAfterFailedInstall(): Promise<void> {
  try {
    await reopenProfiles(await takeNote())
  } catch (error) {
    console.warn('[profiles] could not open the profile apps again:', error)
  }
}
