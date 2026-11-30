// The desktop's profile state store; a new app profile's copied settings apply once it loads, and a
// profile made before profile icons gets its own icon.
// Here so main-process-ready-foundation.ts stays under max-lines.
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { createProfileStateStoreForStartup as createStore } from '../persistence/profile-state/startup/profile-state-startup-authority'
import { applyAppProfileSettingsSeed } from './app-profile-startup'
import { makeMissingProfileIcon } from './app-profile-missing-icon'

export async function createProfileStateStoreForStartup(
  input: Parameters<typeof createStore>[0]
): ReturnType<typeof createStore> {
  const profileState = await createStore(input)
  applyAppProfileSettingsSeed(getAppEnvironment().getPath('userData'), profileState.store)
  makeMissingProfileIcon(() => profileState.store.getSettings().appIcon)
  return profileState
}
