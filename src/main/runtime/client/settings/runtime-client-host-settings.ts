import { projectHostOwnedSettings } from '../../../../shared/settings/host-owned-settings'

type HostSettingsInput = Parameters<typeof projectHostOwnedSettings>[0]

/** The host-owned settings, plus whether new Claude chats start with Remote Control. */
export function projectHostClientSettings(
  settings: HostSettingsInput
): ReturnType<typeof projectHostOwnedSettings> & { claudeRemoteControlForNewChats: boolean } {
  return {
    ...projectHostOwnedSettings(settings),
    claudeRemoteControlForNewChats: settings.claudeRemoteControlForNewChats === true
  }
}
