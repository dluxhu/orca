#!/usr/bin/env bash
# Usage: combine.sh <tag> <check worktree>
# The combined check tree: detaches <check worktree> at <tag>, then merges each branch of the
# release order as a --no-ff merge: local dlux/* refs (heads.sh shows that they match origin), or
# with REMOTE=origin the fetched ones, as build-release.sh reads them.
# Run the checks on it (checks.sh). The tree of the release that build-release.sh makes must be
# the same tree: git diff --quiet <combined> release/<version>.
# VERSION=<version> puts the fork version into package.json at the end, as build-release.sh does.
# RESUME=1 goes on from the current HEAD after a fixed conflict. Only what rerere itself resolved
# is staged, as in build-release.sh: a delete/change or binary conflict has no markers, and stops.
# Local only: no hooks run, nothing is pushed.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
[ $# -eq 2 ] || { sed -n '2p' "$0" >&2; exit 64; }
tag=$1 refs=${REMOTE:+$REMOTE/}dlux
order=$(release_order) || exit 1
cd "$2" || exit 1
[ -z "$(git status --short)" ] || { echo "dirty $2" >&2; exit 1; }
[ "${RESUME:-}" = 1 ] || git checkout -q --detach "$tag" || exit 1
for b in $order; do
  if git merge-base --is-ancestor "$refs/$b" HEAD; then echo "contained $b"; continue; fi
  if ! git -c core.hooksPath=/dev/null -c rerere.autoUpdate=true merge -q --no-ff --no-edit -m "Merge dlux/$b" "$refs/$b" >/dev/null 2>&1; then
    left=$(git diff --name-only --diff-filter=U)
    # A file the branch has as the tag has it is not its change: keep the combined version. A file
    # that neither has can be one that the branch deletes.
    for f in $left; do
      if git cat-file -e "$refs/$b:$f" 2>/dev/null && git diff --quiet "$tag" "$refs/$b" -- "$f"; then git checkout -q --ours -- "$f" && git add -f -- "$f"; fi
    done
    left=$(git diff --name-only --diff-filter=U)
    if [ -z "$left" ]; then git -c core.hooksPath=/dev/null commit -q --no-edit && echo "merged $b (rerere)" && continue; fi
    echo "CONFLICT $b:"; echo "$left"; exit 1
  fi
  echo "merged $b"
done
[ -z "${VERSION:-}" ] || "$here/stamp-version.sh" "$PWD" "$VERSION" || exit 1
echo "combined $(git rev-parse --short=11 HEAD) tree $(git rev-parse --short=11 'HEAD^{tree}')"
