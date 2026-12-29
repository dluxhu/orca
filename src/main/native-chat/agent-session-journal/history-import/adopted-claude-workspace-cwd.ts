import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

/** A resumed Claude conversation records each folder it ran in; the one that is the workspace
 *  wins. It can reach the workspace after its first folder, so reading goes on until then. */
export function claudeWorkspaceCwdTracker(workspaceCwd: string) {
  const workspace = normalizeRuntimePathForComparison(workspaceCwd.trim())
  let match: string | null = null
  return {
    observe(recorded: string | null): void {
      if (recorded && normalizeRuntimePathForComparison(recorded.trim()) === workspace) {
        match ??= recorded
      }
    },
    match: (): string | null => match
  }
}
