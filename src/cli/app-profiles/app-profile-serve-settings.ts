// `orca profiles set-serve <id|default>`: the saved serve settings (profiles.json `serve`, and the
// default app's `defaultServe`). Every serve job of the app carries them as `orca serve` flags.
// See docs/fork/profiles-design.md, section 4.
import { homedir } from 'node:os'
import {
  appProfilesRoot,
  readAppProfileRegistry,
  type AppServeSettings
} from '../../shared/app-profiles/app-profile-paths'
import { getServeOptionValidationError } from '../../shared/remote-runtime/serve-supervisor/serve-option-validation'
import { runServeServiceManager } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveServeBindValue } from '../runtime/commands/serve-bind-flag'
import { getPlatformUserDataPath } from '../runtime/profile/metadata'
import { runTool } from './app-profile-create'
import {
  editServeJob,
  prepare,
  refuseOtherServer,
  rootOf,
  updateEntry,
  type EditAppProfileOptions,
  type ServeServiceChange
} from './app-profile-edit'
import { readAppProfileRuntime, serveServiceUnitOf } from './app-profile-list'
import { rewriteServeUnitFlags, withRegistryLockAsync, writeRegistry } from './app-profile-registry'

/** The options of set-serve; undefined: not given. */
export type ServeSettingsInput = {
  bind?: string
  pairingAddress?: string
  refusePublic?: boolean
  pairing?: boolean
}

/**
 * What profiles.json saves, checked as `orca serve` checks its flags. No option saves nothing: the
 * job stays `--no-pairing` on the default bind. Saved settings refuse public addresses unless the
 * owner turns that off, so a network bind never widens what the server accepts by itself.
 */
export function appServeSettingsOf(input: ServeSettingsInput): AppServeSettings | undefined {
  if (Object.values(input).every((value) => value === undefined)) {
    return undefined
  }
  const bind = input.bind === undefined ? undefined : resolveServeBindValue(input.bind)
  const refusePublic = input.refusePublic ?? true
  const pairing = input.pairing ?? false
  const error = getServeOptionValidationError({
    bind,
    noPairing: !pairing,
    mobilePairing: false,
    refusePublic,
    recipeJson: false,
    projectRoot: null
  })
  if (error) {
    throw new RuntimeClientError('invalid_argument', error)
  }
  if (input.pairingAddress !== undefined && !input.pairingAddress.trim()) {
    throw new RuntimeClientError('invalid_argument', '--pairing-address needs a host.')
  }
  return {
    ...(bind === undefined ? {} : { bind }),
    ...(input.pairingAddress === undefined ? {} : { pairingAddress: input.pairingAddress }),
    refusePublic,
    pairing
  }
}

export type ServeSettingsChange = {
  id: string
  serve: AppServeSettings | null
  serveServiceInstalled: boolean
  serveService: ServeServiceChange
}

/** Saves the serve settings and puts them into the app's serve job, which restarts when loaded. */
export async function setAppServeSettings(
  options: Omit<EditAppProfileOptions, 'id'> & {
    id: string
    settings: ServeSettingsInput
    defaultUserDataPath?: string
  }
): Promise<ServeSettingsChange> {
  const serve = appServeSettingsOf(options.settings)
  const flags = serve === undefined ? {} : { ...serve }
  const rewrite = (jobFile: string): boolean => rewriteServeUnitFlags(jobFile, flags)
  const home = options.home ?? homedir()
  const uid = options.uid ?? process.getuid?.() ?? 0
  const serviceRun = options.serviceRun ?? runServeServiceManager
  if (options.id.toLowerCase() === 'default') {
    const root = appProfilesRoot(options.env ?? process.env, home)
    return withRegistryLockAsync(root, async () => {
      const registry = readAppProfileRegistry(root)
      if (!registry) {
        throw new RuntimeClientError(
          'invalid_argument',
          'There are no profiles, so the default app keeps its built-in serve settings.'
        )
      }
      const userDataPath = options.defaultUserDataPath ?? getPlatformUserDataPath()
      const unit = serveServiceUnitOf(userDataPath, true, home)
      const { owner, serverWindow } = await readAppProfileRuntime({ userDataPath }, true, {
        home,
        uid,
        serviceRun,
        isAlive: options.isAlive
      })
      refuseOtherServer(owner, 'Default', 'edit')
      // A server with a window keeps running; its unit gets the settings for its next start.
      const loaded =
        !serverWindow &&
        (await serviceRun('launchctl', ['print', `gui/${uid}/${unit.label}`])).code === 0
      const run = options.run ?? runTool
      const edited = editServeJob({ run, uid, unit, loaded }, rewrite, () => {
        const { defaultServe: _old, ...rest } = registry
        writeRegistry(root, serve === undefined ? rest : { ...rest, defaultServe: serve })
      })
      return { id: 'default', serve: serve ?? null, ...edited }
    })
  }
  return withRegistryLockAsync(rootOf(options, 'edit'), async () => {
    const context = await prepare(options, 'edit', true)
    const unit = serveServiceUnitOf(context.entry.userDataPath, false, context.home)
    const loaded =
      !context.serverWindow &&
      (await serviceRun('launchctl', ['print', `gui/${context.uid}/${unit.label}`])).code === 0
    const edited = editServeJob({ ...context, unit, loaded }, rewrite, () =>
      updateEntry(context, (registry) => ({
        ...registry,
        profiles: registry.profiles.map((profile) => {
          if (profile.id !== context.entry.id) {
            return profile
          }
          const { serve: _old, ...rest } = profile
          return serve === undefined ? rest : { ...rest, serve }
        })
      }))
    )
    return { id: context.entry.id, serve: serve ?? null, ...edited }
  })
}
