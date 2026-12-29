// Fork patch (app profiles): the Login Items name of a profile's serve LaunchAgent. Shared by the
// CLI, which writes the unit, and the main process, which adds the key to an older unit.

/**
 * System Settings > Login Items lists the job under these apps' names and icons, not as a bare
 * `orca`. Inserted after the Label.
 */
export function associatedBundleIdsXml(ids: readonly string[]): string {
  if (ids.length === 0) {
    return ''
  }
  const strings = ids.map((id) => `    <string>${xmlText(id)}</string>`).join('\n')
  return `  <key>AssociatedBundleIdentifiers</key>\n  <array>\n${strings}\n  </array>\n`
}

function xmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
