import { isQuittingForUpdate } from '../../updater/updater-service-slot'
import { quitFromUserCommand } from '../main-window/main-window-actions'
import { quitProcess } from '../quit/process-quit-request'
import { profileAwareQuit } from '../../app-profiles/app-profile-quit'
import { installServeNativeQuitGuard } from './serve-native-quit-guard'
import { registerServeSignalHandlers } from './serve-signal-handlers'

/** Register after ready to reclaim Node signals from Electron native handling; signals terminate serve while user Quit closes desktop windows (#15537). */
export function installServeQuitHandling(): void {
  const quitOrClose = profileAwareQuit(quitFromUserCommand)
  // Retry app.quit for every signal: renderer beforeunload may have vetoed the previous attempt.
  registerServeSignalHandlers(process, quitProcess)
  installServeNativeQuitGuard({
    platform: process.platform,
    isQuittingForUpdate,
    // Fork patch (app profiles): a profile that does not keep running in the background stops.
    closeDesktopWindows: () => void quitOrClose()
  })
}
