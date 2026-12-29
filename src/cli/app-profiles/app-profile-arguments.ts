import { reportCliError } from '../output/cli-error'
import { runProfilesCommand } from './app-profile-commands'
import { selectAppProfile } from './app-profile-selection'

/**
 * `--profile <id>` before the command selects an app profile, before any parse or check. Returns
 * the rest of argv, or null when the command is done: `orca profiles …` are local commands
 * outside the command specs.
 */
export async function takeAppProfileArgs(argv: string[]): Promise<string[] | null> {
  try {
    const rest = selectAppProfile(argv)
    if (rest[0] === 'profiles') {
      await runProfilesCommand(rest.slice(1))
      return null
    }
    return rest
  } catch (error) {
    reportCliError(error, argv.includes('--json'))
    process.exitCode = 1
    return null
  }
}
