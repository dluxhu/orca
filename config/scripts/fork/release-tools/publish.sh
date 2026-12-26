#!/usr/bin/env bash
# Usage: publish.sh <release worktree> <version> <notes file>
# PATCHES.md "Release steps" 6, after the pushes: makes the GitHub release v<version> on the fork
# from the pushed tag, with the zip, the dmg, both blockmaps, latest-mac.yml and the Linux server
# files. It refuses a build that notarized.sh does not pass (not notarized, not stapled, metadata
# out of date), and a commit whose Linux files did not pass fork-server-release.yml on
# release/<version>: servers install the newest release, so it never goes out without them. Then
# it checks that /releases/latest/download/latest-mac.yml serves the version and the files.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ $# -eq 3 ] || { sed -n '2p' "$0" >&2; exit 64; }
W=$1 VERSION=$2 NOTES=$3
REPO=dluxhu/orca
D=$W/dist
[ -s "$NOTES" ] || { echo "refusing: no notes in $NOTES" >&2; exit 1; }
"$HERE/notarized.sh" "$D" || { echo "refusing: the build in $D is not signed, notarized and stapled" >&2; exit 1; }
grep -qx "version: $VERSION" "$D/latest-mac.yml" || { echo "refusing: latest-mac.yml is not $VERSION" >&2; exit 1; }
ZIP=$(ls "$D"/*-mac.zip | head -1) DMG=$(ls "$D"/*.dmg | head -1)
# Upload each file under the name latest-mac.yml gives it (the zip is "Orca @dLux-..." on disk).
up=$(mktemp -d "${TMPDIR:-/tmp}/fork-publish.XXXXXX"); trap 'rm -rf "$up"' EXIT
for f in "$ZIP" "$DMG"; do
  case $f in *.dmg) suffix=.dmg ;; *) suffix=-mac.zip ;; esac
  url=$(sed -nE "s/^  - url: (.*$suffix)$/\1/p" "$D/latest-mac.yml")
  [ -n "$url" ] || { echo "refusing: no $suffix entry in latest-mac.yml" >&2; exit 1; }
  ln -s "$f" "$up/$url"; ln -s "$f.blockmap" "$up/$url.blockmap"
done
sha=$(git -C "$W" rev-parse HEAD)
run=$(gh run list -R "$REPO" --workflow fork-server-release.yml --branch "release/$VERSION" --commit "$sha" \
  --event push --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
[ -n "$run" ] || { echo "refusing: no successful fork-server-release.yml run of $sha on release/$VERSION" >&2; exit 1; }
linux=$(mktemp -d "${TMPDIR:-/tmp}/fork-publish-linux.XXXXXX"); trap 'rm -rf "$up" "$linux"' EXIT
gh run download "$run" -R "$REPO" -D "$linux" -n orca-server-linux-x64 -n orca-server-linux-arm64 || exit 1
for arch in x64 arm64; do
  f=$(find "$linux" -name "orca-server-linux-$arch.tar.gz") sum=$(find "$linux" -name "orca-server-linux-$arch.tar.gz.sha256")
  [ -s "$f" ] && [ -s "$sum" ] || { echo "refusing: run $run has no $arch server tarball" >&2; exit 1; }
  ln -s "$f" "$up/"; cat "$sum" >>"$up/orca-server-sha256sums.txt"
done
(cd "$up" && shasum -a 256 -c orca-server-sha256sums.txt) || { echo "refusing: Linux checksums" >&2; exit 1; }
# A zero-width space after "@" keeps GitHub from reading the title as a mention.
ZWSP=$'\xe2\x80\x8b'
gh release create "v$VERSION" -R "$REPO" --verify-tag --latest --title "Orca @${ZWSP}dLux $VERSION" \
  --notes-file "$NOTES" "$up"/* "$D/latest-mac.yml" || exit 1
served=$(curl -fsSL "https://github.com/$REPO/releases/latest/download/latest-mac.yml") ||
  { echo "FAIL: /releases/latest/download/latest-mac.yml"; exit 1; }
if [ "$served" = "$(cat "$D/latest-mac.yml")" ]; then
  echo "PASS /releases/latest/download/latest-mac.yml serves $VERSION, the same file as the build's"
else
  echo "FAIL /releases/latest/download/latest-mac.yml differs from the build's"; exit 1
fi
