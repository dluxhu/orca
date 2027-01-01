// Fork patch (app profiles): every window's preload reads the profile's folders from its argv.
import { getAppProfile } from './app-profile'
import {
  formatAppProfileDirArgument,
  formatOrcaHomeDirArgument
} from '../../shared/app-profiles/app-profile-dir-argument'
import { orcaHomeDir } from '../../shared/app-profiles/app-profile-homes'

export function appProfileWindowArguments(): string[] {
  const appProfile = getAppProfile()
  return [
    ...(appProfile ? [formatAppProfileDirArgument(appProfile.userDataPath)] : []),
    formatOrcaHomeDirArgument(orcaHomeDir())
  ]
}
