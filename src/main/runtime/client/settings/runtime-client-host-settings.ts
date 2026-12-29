import { projectHostOwnedSettings } from '../../../../shared/settings/host-owned-settings'

type HostSettingsInput = Parameters<typeof projectHostOwnedSettings>[0]
type WithheldSettings = Parameters<typeof projectHostOwnedSettings>[1]

/** The host-owned settings, plus whether new Claude chats start with Remote Control. */
export function projectHostClientSettings(
  settings: HostSettingsInput,
  withheld?: WithheldSettings
): ReturnType<typeof projectHostOwnedSettings> & { claudeRemoteControlForNewChats: boolean } {
  return {
    ...projectHostOwnedSettings(settings, withheld),
    claudeRemoteControlForNewChats: settings.claudeRemoteControlForNewChats === true
  }
}
