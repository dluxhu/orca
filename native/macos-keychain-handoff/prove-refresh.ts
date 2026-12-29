// One refresh of prove-handoff.ts, as an app start or `orca serve` makes it.
import { refreshAppProfileBundle } from '../../src/cli/app-profiles/app-profile-bundle-refresh'
import { runTool } from '../../src/cli/app-profiles/app-profile-create'

const [appPath, defaultApp, userDataPath, serve] = process.argv.slice(2)
const options = { userDataPath, unattended: serve === 'serve' }
const changed = refreshAppProfileBundle(appPath, defaultApp, runTool, options)
console.log(changed ? 'rebuilt' : 'unchanged')
