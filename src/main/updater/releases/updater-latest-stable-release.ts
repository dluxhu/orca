import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import {
  APP_RELEASE_REPO,
  getVersionChannel,
  normalizeTagToVersion
} from '../../../shared/updater/release-channel'
import { getPlatformManifestStatus, requestReleaseHead } from './updater-release-readiness'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'

// GitHub repository names allow only [A-Za-z0-9._-], so `.` is the one regex character to escape.
const RELEASE_TAG_PATH_RE = new RegExp(
  `^/${APP_RELEASE_REPO.replaceAll('.', '\\.')}/releases/tag/([^/]+)$`
)

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION
): Promise<LatestStableReleaseTagResult> {
  try {
    // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
    const latestUrl = `https://github.com/${APP_RELEASE_REPO}/releases/latest`
    const response = await requestReleaseHead(latestUrl)
    if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
      return { tag: null }
    }
    const target = new URL(response.redirectUrl, latestUrl)
    const match = target.pathname.match(RELEASE_TAG_PATH_RE)
    if (target.origin !== 'https://github.com' || !match) {
      return { tag: null }
    }
    const tag = decodeURIComponent(match[1])
    const version = normalizeTagToVersion(tag)
    // Fork patch: a stable fork version (`-dlux.N`) is a semver prerelease, but it is the stable channel.
    if (getVersionChannel(version) !== 'stable') {
      return { tag: null }
    }
    const manifest = await getPlatformManifestStatus(tag)
    if (manifest.readiness !== 'ready') {
      return { tag: null }
    }
    return isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch {
    return { tag: null }
  }
}
