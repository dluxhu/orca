// A profile app after an Orca update: docs/fork/profiles-design.md, section 7.
import { spawnProcess } from '@orca/process-host'
import { dirname, join, resolve } from 'node:path'
import { app, dialog } from 'electron'
import { refreshAppProfileBundle } from '../../cli/app-profiles/app-profile-bundle-refresh'
import { defaultAppOf, runTool } from '../../cli/app-profiles/app-profile-create'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  SERVE_LAUNCHD_LABEL_PREFIX,
  serveProfileSuffix
} from '../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'

// After this process exits: restart the profile's own serve job, so it runs the new bundle while
// someone is at the screen for its one Keychain prompt, and wait up to 30 s for its runtime file.
// A job that is not loaded fails the kickstart, so the bundle opens at once.
export const START_AGAIN_SCRIPT = [
  'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done',
  'old=$(cat "$3" 2>/dev/null)',
  'if /bin/launchctl kickstart -k "$2" >/dev/null 2>&1; then',
  '  i=0',
  '  while [ $i -lt 150 ]; do',
  '    now=$(cat "$3" 2>/dev/null)',
  '    if [ -n "$now" ] && [ "$now" != "$old" ]; then break; fi',
  '    sleep 0.2; i=$((i+1))',
  '  done',
  'fi',
  'exec /usr/bin/open -n "$0"'
].join('\n')

/**
 * Starts the bundle again after this process exits; a detached shell outlives it. A running serve
 * of the profile holds the profile, so the new start opens its window in that serve.
 */
function startAgainAfterExit(bundle: string, userDataPath: string): void {
  const job = `gui/${process.getuid?.() ?? 0}/${SERVE_LAUNCHD_LABEL_PREFIX}.${serveProfileSuffix(userDataPath)}`
  // app.relaunch() would use the helper path of the old CFBundleName, which a refresh renames.
  spawnProcess({
    program: '/bin/sh',
    args: [
      '-c',
      START_AGAIN_SCRIPT,
      bundle,
      String(process.pid),
      job,
      getRuntimeMetadataPath(userDataPath)
    ],
    detached: true,
    stdio: 'ignore'
  }).unref()
}

/**
 * A serve start: a refresh signs the bundle again, and the new signature makes macOS ask once for
 * the Keychain item, a prompt that a headless server would wait on. So serve only logs that the
 * profile app is out of date; its next desktop start refreshes it. True: a refresh is due.
 */
export function noteOutdatedServingProfileApp(
  userDataPath: string,
  deps: { refresh?: typeof refreshAppProfileBundle; log?: (line: string) => void } = {}
): boolean {
  const refresh = deps.refresh ?? refreshAppProfileBundle
  const log = deps.log ?? console.warn
  const bundle = resolve(dirname(process.execPath), '..', '..')
  const checkFile = join(userDataPath, 'profile-runtime-check.txt')
  try {
    const options = { checkFile, userDataPath, checkOnly: true }
    if (!refresh(bundle, defaultAppOf(bundle), runTool, options)) {
      return false
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log(`[profile] Could not check the profile app ${bundle}: ${reason}`)
    return false
  }
  log(
    `[profile] The profile app ${bundle} runs an older Orca runtime; this server keeps it. ` +
      'To update it, open the profile app once (from Finder or the Dock): it updates itself ' +
      'and restarts its serve service from the updated app. ' +
      "macOS then asks once for the profile's Keychain item; choose Always Allow."
  )
  return true
}

/**
 * Runs before the profile's locks. The profile app runs its own copy of the Electron runtime, and
 * the default app's app.asar. When the default app's runtime parts change (templateKeyOf), the app
 * copies the new runtime into its bundle, restarts its own serve job and starts again. True: the
 * app exits now.
 * `serve`: only noteOutdatedServingProfileApp runs.
 */
export function refreshOutdatedProfileApp(
  userDataPath: string,
  serve = false,
  deps: {
    refresh?: typeof refreshAppProfileBundle
    startAgain?: (bundle: string, userDataPath: string) => void
  } = {}
): boolean {
  if (serve) {
    noteOutdatedServingProfileApp(userDataPath, { refresh: deps.refresh })
    return false
  }
  const refresh = deps.refresh ?? refreshAppProfileBundle
  const startAgain = deps.startAgain ?? startAgainAfterExit
  const bundle = resolve(dirname(process.execPath), '..', '..')
  const checkFile = join(userDataPath, 'profile-runtime-check.txt')
  try {
    if (!refresh(bundle, defaultAppOf(bundle), runTool, { checkFile, userDataPath })) {
      return false
    }
  } catch (error) {
    // The bundle is as it was: the app starts with its old runtime.
    dialog.showErrorBox(
      'Orca could not update this profile app',
      `${error instanceof Error ? error.message : String(error)}\n\nIt starts with its old version.`
    )
    return false
  }
  startAgain(bundle, userDataPath)
  app.exit(0)
  return true
}
