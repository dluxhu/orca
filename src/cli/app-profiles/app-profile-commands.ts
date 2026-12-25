// `orca profiles create|rename|set-icon|icon-preview|set-port|set-serve|remove|list|manager`:
// local commands.
// See docs/fork/profiles-design.md, section 6.
import { existsSync } from 'node:fs'
import {
  appProfilesRoot,
  PROFILE_MANAGER_ARG,
  profileManagerAppPath,
  readAppProfileRegistry
} from '../../shared/app-profiles/app-profile-paths'
import { getMacAppBundlePath } from '../runtime/serve/updates/mac-app-update-bundle'
import { getPackagedElectronExecutable } from '../runtime/app-launch/packaged-cli-interpreter'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import { RuntimeClientError } from '../runtime/connection/types'
import { createAppProfile, defaultAppOf, runTool } from './app-profile-create'
import { appProfileIconSourceFromFlags, makeAppProfileIcon } from './app-profile-icon'
import { largestIcnsPng } from './app-profile-icns'
import { setAppProfileIcon, setDefaultAppIcon } from './app-profile-set-icon'
import { renameAppProfile, setAppProfilePort } from './app-profile-edit'
import { removeAppProfile } from './app-profile-remove'
import { setDefaultAppPort } from './app-profile-default-port'
import { setAppServeSettings } from './app-profile-serve-settings'
import { listAppProfiles } from './app-profile-list'

const USAGE = `Usage:
  orca profiles create <name> [--id <id>] [--port <port>] [--icon-badge <char>] [--icon-style <style>]
      [--icon-color <#rrggbb>] [--icon-image <file>] [--icon-file <file>]
  orca profiles rename <id> --name <name>
  orca profiles set-icon <id|default> [--icon-badge <char>] [--icon-style <style>]
      [--icon-color <#rrggbb>] [--icon-image <file>] [--icon-file <file>] [--no-badge]
      [--icon-base <classic|watercolor|blue|file>] [--if-missing] [--while-running]
  orca profiles icon-preview [--id <id>] [--icon-…] --json
  orca profiles set-port <id|default> --port <port>
  orca profiles set-serve <id|default> [--bind <ip>] [--pairing-address <host>] [--refuse-public | --no-refuse-public] [--pairing on|off]
  orca profiles remove <id> [--keep-data]
  orca profiles list [--json]
  orca profiles manager`

type Parsed = { positional: string[]; values: Map<string, string>; flags: Set<string> }

const VALUE_FLAGS = new Set([
  '--id',
  '--port',
  '--name',
  '--settings-file',
  '--icon-badge',
  '--icon-style',
  '--icon-color',
  '--icon-image',
  '--icon-file',
  '--icon-base',
  '--bind',
  '--pairing-address',
  '--pairing'
])

function parse(argv: string[]): Parsed {
  const parsed: Parsed = { positional: [], values: new Map(), flags: new Set() }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i]
      if (value === undefined) {
        throw new RuntimeClientError('invalid_argument', `${arg} needs a value.\n${USAGE}`)
      }
      parsed.values.set(arg, value)
    } else if (arg.startsWith('--')) {
      parsed.flags.add(arg)
    } else {
      parsed.positional.push(arg)
    }
  }
  return parsed
}

/** set-serve replaces all settings: an option that is not given goes back to its default. */
function serveSettingsOf(parsed: Parsed): Parameters<typeof setAppServeSettings>[0]['settings'] {
  const pairing = parsed.values.get('--pairing')
  if (pairing !== undefined && pairing !== 'on' && pairing !== 'off') {
    throw new RuntimeClientError('invalid_argument', `--pairing is on or off.\n${USAGE}`)
  }
  const refuse = parsed.flags.has('--refuse-public')
  const noRefuse = parsed.flags.has('--no-refuse-public')
  if (refuse && noRefuse) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --refuse-public or --no-refuse-public, not both.'
    )
  }
  return {
    bind: parsed.values.get('--bind'),
    pairingAddress: parsed.values.get('--pairing-address'),
    refusePublic: refuse ? true : noRefuse ? false : undefined,
    pairing: pairing === undefined ? undefined : pairing === 'on'
  }
}

function portOf(parsed: Parsed): number | undefined {
  const raw = parsed.values.get('--port')
  return raw === undefined ? undefined : Number(raw)
}

/** The default app of the app that runs this CLI. */
function runningDefaultApp(): string {
  // On the bundled Node, the launcher names the app executable.
  const executable = getPackagedElectronExecutable() ?? process.execPath
  const appPath = getMacAppBundlePath(executable)
  if (!appPath) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run this command with the orca CLI of an Orca app.'
    )
  }
  return defaultAppOf(appPath)
}

function print(result: unknown, json: boolean, text: string): void {
  process.stdout.write(json ? `${JSON.stringify({ ok: true, result }, null, 2)}\n` : `${text}\n`)
}

function iconOf(parsed: Parsed): ReturnType<typeof appProfileIconSourceFromFlags> {
  return appProfileIconSourceFromFlags(
    (flag) => parsed.values.get(flag) ?? (parsed.flags.has(flag) ? '' : undefined)
  )
}

function oneId(parsed: Parsed): string {
  if (parsed.positional.length !== 1) {
    throw new RuntimeClientError('invalid_argument', USAGE)
  }
  return parsed.positional[0]
}

/**
 * The `open` arguments of `orca profiles manager`: the Profile Manager app, which `open` starts
 * once and brings to the front after that. A default app without it opens its own window.
 */
export function profileManagerOpenArgs(
  defaultApp: string,
  exists: (path: string) => boolean = existsSync
): string[] {
  const managerApp = profileManagerAppPath(defaultApp)
  // The app is always args[1]. -n starts a second process: it gives the argument to the running
  // app and exits.
  return exists(managerApp)
    ? ['-a', managerApp]
    : ['-a', defaultApp, '-n', '--args', PROFILE_MANAGER_ARG]
}

export async function runProfilesCommand(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  const parsed = parse(rest)
  const json = parsed.flags.has('--json')
  if (process.platform !== 'darwin') {
    throw new RuntimeClientError('unsupported_platform', 'Profiles are only on macOS.')
  }
  switch (command) {
    case 'create': {
      const entry = createAppProfile({
        name: oneId(parsed),
        id: parsed.values.get('--id'),
        port: portOf(parsed),
        settingsFile: parsed.values.get('--settings-file'),
        icon: iconOf(parsed),
        defaultAppPath: runningDefaultApp(),
        // --pin-root: test runs with ORCA_PROFILES_ROOT; an inherited root must not stick in a bundle.
        pinRoot: parsed.flags.has('--pin-root')
      })
      print(entry, json, JSON.stringify(entry, null, 2))
      return
    }
    case 'rename': {
      const name = parsed.values.get('--name')
      if (name === undefined) {
        throw new RuntimeClientError('invalid_argument', USAGE)
      }
      const entry = await renameAppProfile({ id: oneId(parsed), name })
      const service = {
        none: `No serve service of Orca names this profile. A service of your own that starts "${entry.appPath}" by its old path needs the new path.`,
        updated: 'The serve service now starts the app by its new path.',
        restarted: 'The serve service now starts the app by its new path. It runs again.',
        removed: ''
      }[entry.serveService]
      print(entry, json, `Renamed "${entry.id}" to "${entry.name}": ${entry.appPath}\n${service}`)
      return
    }
    case 'set-icon': {
      const id = oneId(parsed)
      if (id.toLowerCase() === 'default') {
        const result = await setDefaultAppIcon(iconOf(parsed) ?? { kind: 'badge' }, {
          defaultAppPath:
            readAppProfileRegistry(appProfilesRoot())?.defaultAppPath ?? runningDefaultApp(),
          defaultUserDataPath: getPlatformUserDataPath()
        })
        print(result, json, 'The icon of the default app is new.')
        return
      }
      // --if-missing: the profile app asks for the icon of a profile made before profile icons.
      const entry = await setAppProfileIcon(id, iconOf(parsed) ?? { kind: 'badge' }, {
        ifMissing: parsed.flags.has('--if-missing'),
        whileRunning: parsed.flags.has('--while-running')
      })
      print(entry, json, `The icon of "${entry.id}" is new.`)
      return
    }
    case 'icon-preview': {
      // The Profile Manager's preview. The profile of --id does not block its own badge.
      const registry = readAppProfileRegistry(appProfilesRoot())
      const id = parsed.values.get('--id')
      const made = makeAppProfileIcon(
        registry?.defaultAppPath ?? runningDefaultApp(),
        iconOf(parsed) ?? { kind: 'badge' },
        (registry?.profiles ?? []).filter((p) => p.id !== id).map((p) => p.icon)
      )
      const png = largestIcnsPng(made.icns)?.toString('base64') ?? ''
      const menuBarPng = made.menuBarPng?.toString('base64') ?? ''
      print({ png, menuBarPng, icon: made.icon }, json, JSON.stringify(made.icon))
      return
    }
    case 'set-port': {
      const port = portOf(parsed)
      if (port === undefined) {
        throw new RuntimeClientError('invalid_argument', USAGE)
      }
      const id = oneId(parsed)
      const entry =
        id.toLowerCase() === 'default'
          ? await setDefaultAppPort({ port, defaultUserDataPath: getPlatformUserDataPath() })
          : await setAppProfilePort({ id, port })
      const note =
        entry.serveService === 'restarted'
          ? '\nThe serve service runs again, on the new port.'
          : entry.serveService === 'updated'
            ? '\nThe serve service uses the new port from its next start.'
            : entry.serveServiceInstalled
              ? `\nInstall the serve service again: orca --profile ${entry.id} serve service install --port ${entry.port}`
              : ''
      const warning = entry.warning ? `\n${entry.warning}` : ''
      print(entry, json, `The port of "${entry.id}" is ${entry.port}.${note}${warning}`)
      return
    }
    case 'set-serve': {
      const id = oneId(parsed)
      const change = await setAppServeSettings({
        id,
        settings: serveSettingsOf(parsed),
        defaultUserDataPath: getPlatformUserDataPath()
      })
      const job = {
        restarted: '\nThe serve service runs again, with them.',
        updated: '\nThe serve service uses them from its next start.',
        none: '',
        removed: ''
      }[change.serveService]
      const what = change.serve
        ? `The serve settings of "${change.id}": ${JSON.stringify(change.serve)}.`
        : `"${change.id}" has no serve settings: its server runs as built.`
      print(change, json, `${what}${job}`)
      return
    }
    case 'remove': {
      const keepData = parsed.flags.has('--keep-data')
      const result = await removeAppProfile({ id: oneId(parsed), keepData })
      print(
        result,
        json,
        `Removed "${result.id}". The app${keepData ? ' is' : ' and its data are'} in the Trash.`
      )
      return
    }
    case 'list': {
      const rows = await listAppProfiles({
        defaultAppPath:
          readAppProfileRegistry(appProfilesRoot())?.defaultAppPath ?? runningDefaultApp(),
        defaultUserDataPath: getPlatformUserDataPath()
      })
      print(
        rows,
        json,
        rows
          .map((row) => `${row.id}\t${row.name}\t${row.state}\t${row.port}\t${row.appPath}`)
          .join('\n')
      )
      return
    }
    case 'manager': {
      const defaultApp =
        readAppProfileRegistry(appProfilesRoot())?.defaultAppPath ?? runningDefaultApp()
      const args = profileManagerOpenArgs(defaultApp)
      runTool('/usr/bin/open', args)
      print({ opened: args[1] }, json, `Opened the Profile Manager: ${args[1]}`)
      return
    }
    default:
      throw new RuntimeClientError('invalid_argument', USAGE)
  }
}
