import { readAppProfileMarker } from '../../../../shared/app-profiles/app-profile-paths'
import { getMacAppBundlePath } from '../updates/mac-app-update-bundle'
import { preflightElectronServe } from './serve-electron-preflight'

/** The Electron preflight. An app profile's serve then updates its own app, which it runs from. */
export function preflightProfileServe(
  args: Parameters<typeof preflightElectronServe>[0],
  executable: string,
  userDataPath: string
): ReturnType<typeof preflightElectronServe> {
  const preflight = preflightElectronServe(args, userDataPath)
  const profileApp =
    readAppProfileMarker(userDataPath) === null ? null : getMacAppBundlePath(executable)
  if (!profileApp) {
    return preflight
  }
  return Promise.resolve(preflight).then(async (refusal) => {
    if (refusal !== null) {
      return refusal
    }
    const { refreshServingProfileApp } =
      await import('../../../app-profiles/app-profile-serve-refresh.js')
    return refreshServingProfileApp(profileApp, userDataPath)
  })
}
