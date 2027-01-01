#!/usr/bin/env bash
# Usage: stamp-version.sh <worktree> <version>
# One commit that puts the fork version (<base>+dlux.<N>) into package.json. build-release.sh runs it
# on the release tree, combine.sh (with VERSION=<version>) on the check tree, so both are the same tree.
set -euo pipefail
[ $# -eq 2 ] || { sed -n '2p' "$0" >&2; exit 64; }
cd "$1"
base=${2%%[-+]*}
grep -q "^  \"version\": \"$base\",\{0,1\}$" package.json || { echo "stamp-version: package.json is not at version $base" >&2; exit 1; }
sed -i.bak "s/^  \"version\": \"$base\"/  \"version\": \"$2\"/" package.json
rm package.json.bak
git -c core.hooksPath=/dev/null commit --quiet -m "release $2: version" package.json
