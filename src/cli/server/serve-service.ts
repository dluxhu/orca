import { reenterPackagedElectron } from '../runtime/app-launch/packaged-cli-interpreter'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalServePort } from '../runtime/commands/serve-port-flag'
import { getOptionalServeBind, resolveServeBindValue } from '../runtime/commands/serve-bind-flag'
import { formatServeServiceInstall, formatServeServiceStatus } from './serve-service-format'
import { resolveLaunchUserDataPath } from '../runtime/profile/launch-user-data-path'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import { appProfileBundleIds, appProfileServiceEnv } from './serve-service-profile'
import { savedServeFlags } from '#shared/app-profiles/app-profile-paths'
import {
  clearServeSupervisorBrake,
  readServeSupervisorBrake
} from '../runtime/serve/supervision/serve-supervisor-brake'
import {
  isStockOrcaSystemdUnit,
  renderServeService,
  resolveServeServiceManager,
  type ServeServiceSpec
} from '../runtime/serve/supervision/serve-service-unit'
import {
  readExistingSystemdUnit,
  writeSystemdUnitSafely
} from '../runtime/serve/supervision/serve-systemd-unit-file'
import { resolveSystemdServeUnitDirectory } from '#shared/remote-runtime/serve-supervisor/systemd-serve-unit-directory'
import { resolveServiceCommand, resolveServicePath } from '../runtime/app-launch/serve-app-launcher'
import {
  removeServeServiceUnit,
  runServeServiceManager,
  type ServeServiceRun
} from '#shared/remote-runtime/serve-supervisor/serve-service-unit-removal'

export type ServeServiceDeps = {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  homeDir: string
  uid: number
  run: ServeServiceRun
}

export function defaultServeServiceDeps(): ServeServiceDeps {
  return {
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    uid: process.getuid?.() ?? 0,
    run: runServeServiceManager
  }
}

function requireManager(platform: NodeJS.Platform): void {
  if (!resolveServeServiceManager(platform)) {
    throw new RuntimeClientError(
      'unsupported_platform',
      '`orca serve service` is not available on Windows yet. Run `orca serve` under a service wrapper of your own.'
    )
  }
}

/** Normalize an optional service bind value while preserving the omitted default. */
function resolveServeServiceBind(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null
  }
  return resolveServeBindValue(raw)
}

/** Build the platform service unit after validating all serve network options. */
async function serviceSpec(
  deps: ServeServiceDeps,
  options: {
    command: string
    port?: string | null
    bind?: string | null
    pairingAddress?: string | null
    allowPublic?: boolean
    refusePublic?: boolean
  }
): Promise<ServeServiceSpec> {
  const userDataPath = resolveLaunchUserDataPath(deps.env)
  // Fork patch (app profiles): the saved serve settings, where no flag of this install says else.
  const saved = savedServeFlags(userDataPath, deps.env, deps.homeDir)
  const systemdUnitDir =
    deps.platform === 'linux'
      ? await resolveSystemdServeUnitDirectory(deps.homeDir, deps.env.XDG_RUNTIME_DIR, deps.run)
      : ''
  return renderServeService({
    platform: deps.platform,
    homeDir: deps.homeDir,
    systemdUnitDir,
    command: options.command,
    userDataPath,
    env: appProfileServiceEnv(userDataPath, deps.env),
    associatedBundleIds: appProfileBundleIds(userDataPath),
    defaultUserDataPath: getPlatformUserDataPath(deps.platform, deps.homeDir),
    path: resolveServicePath(deps.env),
    port: options.port,
    bind: resolveServeServiceBind(options.bind ?? saved.bind),
    pairingAddress: options.pairingAddress ?? saved.pairingAddress,
    allowPublic: options.allowPublic,
    refusePublic: options.refusePublic || (!options.allowPublic && saved.refusePublic),
    pairing: saved.pairing
  })
}

async function lingerState(deps: ServeServiceDeps): Promise<'yes' | 'no' | 'unknown'> {
  const result = await deps.run('loginctl', [
    'show-user',
    String(deps.uid),
    '--property=Linger',
    '--value'
  ])
  const value = result.out.trim()
  return result.code === 0 && (value === 'yes' || value === 'no') ? value : 'unknown'
}

async function mustRun(deps: ServeServiceDeps, program: string, args: string[]): Promise<void> {
  const result = await deps.run(program, args)
  if (result.code !== 0) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`${[program, ...args].join(' ')}\` failed: ${result.out.trim() || `exit ${String(result.code)}`}`
    )
  }
}

/** Render and optionally install the supervised serve service for the current platform. */
export async function installServeService(
  options: {
    command: string | null
    port?: string | null
    bind?: string | null
    pairingAddress?: string | null
    allowPublic?: boolean
    refusePublic?: boolean
    force?: boolean
    dryRun: boolean
    /** Fork patch: false writes the unit (the login item) and starts or stops nothing. */
    start?: boolean
  },
  deps: ServeServiceDeps = defaultServeServiceDeps()
): Promise<Record<string, unknown>> {
  requireManager(deps.platform)
  const userDataPath = resolveLaunchUserDataPath(deps.env)
  const servicePath = resolveServicePath(deps.env)
  const spec = await serviceSpec(deps, {
    ...options,
    command: resolveServiceCommand(options.command, deps)
  })
  if (options.start === false && spec.manager !== 'launchd') {
    throw new RuntimeClientError('invalid_argument', '--no-start is available on macOS only.')
  }
  if (options.dryRun) {
    return { installed: false, dryRun: true, ...spec }
  }
  if (spec.manager === 'systemd') {
    const existing = readExistingSystemdUnit(spec.unitPath)
    if (existing.kind === 'directory') {
      throw new RuntimeClientError(
        'service_unit_customized',
        `Refusing to overwrite directory at ${spec.unitPath}.`
      )
    }
    if (!options.force && existing.kind !== 'absent') {
      if (existing.kind === 'nonregular') {
        throw new RuntimeClientError(
          'service_unit_customized',
          `Refusing to overwrite non-regular systemd unit path at ${spec.unitPath}. Replace it manually or re-run with --force to replace the unit entry itself.`
        )
      }
      if (
        existing.kind === 'too-large' ||
        !isStockOrcaSystemdUnit(existing.content, { userDataPath, path: servicePath })
      ) {
        throw new RuntimeClientError(
          'service_unit_customized',
          `Refusing to overwrite customized or unmanaged systemd unit at ${spec.unitPath}. Move customizations into ${spec.unitPath}.d/override.conf so reinstalls keep them, or re-run with --force to replace it.`
        )
      }
    }
    writeSystemdUnitSafely(spec.unitPath, spec.content, existing, options.force === true)
  } else {
    mkdirSync(dirname(spec.unitPath), { recursive: true })
    writeFileSync(spec.unitPath, spec.content, { mode: 0o644 })
  }
  if (spec.logPath) {
    mkdirSync(dirname(spec.logPath), { recursive: true, mode: 0o700 })
  }
  // Reinstalling retries a supervisor stopped by the crash-loop brake.
  clearServeSupervisorBrake(userDataPath)
  if (spec.manager === 'launchd') {
    // Fork patch: --no-start writes only the LaunchAgent, the login item of the app profiles.
    if (options.start !== false) {
      await deps.run('launchctl', ['bootout', `gui/${deps.uid}/${spec.name}`])
      await mustRun(deps, 'launchctl', ['bootstrap', `gui/${deps.uid}`, spec.unitPath])
    }
    return {
      installed: true,
      manager: spec.manager,
      name: spec.name,
      unitPath: spec.unitPath,
      logPath: spec.logPath
    }
  }
  await mustRun(deps, 'systemctl', ['--user', 'daemon-reload'])
  await mustRun(deps, 'systemctl', ['--user', 'enable', spec.name])
  await mustRun(deps, 'systemctl', ['--user', 'restart', spec.name])
  return {
    installed: true,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    linger: await lingerState(deps)
  }
}

export type ServeServiceStatus = {
  installed: boolean
  manager: ServeServiceSpec['manager']
  name: string
  unitPath: string
  /** Execution-boundary verdict for the supervisor: never guessed when the manager cannot answer. */
  verdict: 'live' | 'exited' | 'unverifiable'
  pid: number | null
  detail: string
  gaveUp: string | null
}

export async function readServeServiceStatus(
  deps: ServeServiceDeps = defaultServeServiceDeps()
): Promise<ServeServiceStatus> {
  requireManager(deps.platform)
  const spec = await serviceSpec(deps, { command: 'orca' })
  const base = {
    installed: existsSync(spec.unitPath),
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    gaveUp: readServeSupervisorBrake(resolveLaunchUserDataPath(deps.env))?.gaveUp?.reason ?? null
  }
  if (spec.manager === 'launchd') {
    const result = await deps.run('launchctl', ['print', `gui/${deps.uid}/${spec.name}`])
    if (result.code === null) {
      return { ...base, verdict: 'unverifiable', pid: null, detail: 'launchctl did not answer' }
    }
    // Other launchctl failures cannot establish an exit, e.g. a missing GUI session over SSH.
    if (result.code === 113) {
      return { ...base, verdict: 'exited', pid: null, detail: 'not loaded' }
    }
    if (result.code !== 0) {
      return {
        ...base,
        verdict: 'unverifiable',
        pid: null,
        detail: result.out.trim() || 'launchctl failed'
      }
    }
    const pid = Number(/^\s*pid = (\d+)/m.exec(result.out)?.[1] ?? 0) || null
    const state = /^\s*state = (\S+)/m.exec(result.out)?.[1] ?? 'unknown'
    return { ...base, verdict: pid ? 'live' : 'exited', pid, detail: state }
  }
  const result = await deps.run('systemctl', [
    '--user',
    'show',
    spec.name,
    '--property=ActiveState,SubState,MainPID'
  ])
  if (result.code !== 0) {
    return {
      ...base,
      verdict: 'unverifiable',
      pid: null,
      detail: 'systemctl --user did not answer'
    }
  }
  const lines = result.out.split('\n')
  const field = (key: string): string => {
    const prefix = `${key}=`
    for (const line of lines) {
      if (line.startsWith(prefix)) {
        return line.slice(prefix.length)
      }
    }
    return ''
  }
  const pid = Number(field('MainPID')) || null
  const active = field('ActiveState')
  return {
    ...base,
    verdict: active === 'active' && pid ? 'live' : 'exited',
    pid,
    detail: `${active || 'unknown'} (${field('SubState') || 'unknown'})`
  }
}

export async function uninstallServeService(
  deps: ServeServiceDeps = defaultServeServiceDeps(),
  /** Fork patch: keepRunning removes only the LaunchAgent file; a loaded job keeps running. */
  options: { keepRunning?: boolean } = {}
): Promise<Record<string, unknown>> {
  requireManager(deps.platform)
  const spec = await serviceSpec(deps, { command: 'orca' })
  if (options.keepRunning) {
    if (spec.manager !== 'launchd') {
      throw new RuntimeClientError('invalid_argument', '--keep-running is available on macOS only.')
    }
    const existed = existsSync(spec.unitPath)
    rmSync(spec.unitPath, { force: true })
    return { removed: existed, manager: spec.manager, name: spec.name, unitPath: spec.unitPath }
  }
  const existed = await removeServeServiceUnit(spec, deps.run, deps.uid)
  return { removed: existed, manager: spec.manager, name: spec.name, unitPath: spec.unitPath }
}

function emit<T>(result: T, json: boolean, format: (value: T) => string): void {
  console.log(json ? JSON.stringify({ ok: true, result }, null, 2) : format(result))
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export const SERVE_SERVICE_HANDLERS: Record<string, CommandHandler> = {
  'serve service install': async ({ flags, json }) => {
    if (flags.get('allow-public') === true && flags.get('refuse-public') === true) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use either --allow-public or --refuse-public, not both.'
      )
    }
    const options = {
      command: optionalString(flags.get('command')),
      // Validate before launchd can loop on a bad value and trip the supervisor brake.
      port: getOptionalServePort(flags),
      bind: getOptionalServeBind(flags),
      pairingAddress: optionalString(flags.get('pairing-address')),
      allowPublic: flags.get('allow-public') === true,
      refusePublic: flags.get('refuse-public') === true,
      force: flags.get('force') === true,
      dryRun: flags.has('dry-run'),
      start: !flags.has('no-start')
    }
    reenterPackagedElectron()
    const result = await installServeService(options)
    emit(result, json, formatServeServiceInstall)
  },
  'serve service status': async ({ json }) => {
    const result = await readServeServiceStatus()
    emit(result, json, formatServeServiceStatus)
  },
  'serve service uninstall': async ({ flags, json }) => {
    const result = await uninstallServeService(undefined, {
      keepRunning: flags.has('keep-running')
    })
    emit(result, json, (value) =>
      value.removed ? `Removed ${String(value.name)}.` : `${String(value.name)} was not installed.`
    )
  }
}
