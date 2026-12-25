#!/usr/bin/env bash
# Usage: notarized.sh <dist folder>
# PATCHES.md "Release steps" 4 and 6: checks that the built release is signed with the fork's
# Developer ID, notarized and stapled, and that latest-mac.yml matches the files. build-app.sh
# runs it after the build and publish.sh before the upload. Prints "result: PASS|FAIL".
set -uo pipefail
[ $# -eq 1 ] || { sed -n '2p' "$0" >&2; exit 64; }
D=$1
A=$(ls -d "$D"/mac-arm64/*.app 2>/dev/null | head -1)
DMG=$(ls "$D"/*.dmg 2>/dev/null | head -1)
ZIP=$(ls "$D"/*-mac.zip 2>/dev/null | head -1)
YML=$D/latest-mac.yml
[ -d "$A" ] && [ -f "$DMG" ] && [ -f "$ZIP" ] && [ -f "$YML" ] ||
  { echo "FAILED: no app, dmg, zip or latest-mac.yml in $D"; echo "result: FAIL"; exit 1; }
# The fork's team, from the source the app was built from.
TEAM=$(sed -nE "s/^ *macTeamId: '([A-Z0-9]+)'.*/\1/p" "$D/../src/shared/fork-identity.ts")
fail=0
check() { if "$@" >/dev/null 2>&1; then echo "PASS $CHECK"; else echo "FAIL $CHECK"; fail=1; fi; }
signed() { # <code>: Developer ID of the fork's team, hardened runtime, secure timestamp
  local info
  info=$(codesign -dv --verbose=4 "$1" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<<"$info" && grep -qx "TeamIdentifier=$TEAM" <<<"$info" &&
    grep -Eq '^CodeDirectory .*flags=[^ ]*[(,]runtime[,)]' <<<"$info" && grep -q '^Timestamp=' <<<"$info"
}
notarized() { grep -q ': accepted$' <<<"$1" && grep -q '^source=Notarized Developer ID$' <<<"$1"; }
cdhash() { codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'; }

echo "=== codesign --verify --deep --strict"
codesign --verify --deep --strict --verbose=2 "$A" 2>&1 | tail -2
CHECK="app --deep --strict" check codesign --verify --deep --strict "$A"
[ -n "$TEAM" ] || { echo "FAIL no macTeamId in src/shared/fork-identity.ts"; fail=1; }
CHECK="app: Developer ID $TEAM, runtime, timestamp" check signed "$A"
CHECK="Computer Use helper: same" check signed "$A/Contents/Resources/Orca Computer Use.app"
CHECK="Menu Bar helper: same" check signed "$A/Contents/Resources/Orca Menu Bar.app"
N="$A/Contents/Applications/Orca Profile Manager.app"
CHECK="Profile Manager app: same" check signed "$N"
for h in "$A"/Contents/Frameworks/*.app "$N"/Contents/Frameworks/*.app "$A"/Contents/MacOS/orca-*; do
  CHECK="$(basename "$h"): same" check signed "$h"
done
echo "=== spctl (app)"
v=$(spctl -a -vv -t exec "$A" 2>&1); grep -v '^origin=' <<<"$v"
CHECK="app: spctl accepted, Notarized Developer ID" check notarized "$v"
echo "=== spctl (dmg)"
v=$(spctl -a -vv -t open --context context:primary-signature "$DMG" 2>&1); grep -v '^origin=' <<<"$v"
CHECK="dmg: spctl accepted, Notarized Developer ID" check notarized "$v"
echo "=== stapler validate"
xcrun stapler validate "$A" 2>&1 | tail -1
xcrun stapler validate "$DMG" 2>&1 | tail -1
CHECK="app: stapled ticket" check xcrun stapler validate "$A"
CHECK="dmg: stapled ticket" check xcrun stapler validate "$DMG"
z=$(mktemp -d "${TMPDIR:-/tmp}/fork-zip.XXXXXX")
ditto -x -k "$ZIP" "$z"
ZA=$(ls -d "$z"/*.app | head -1)
CHECK="zip: holds the notarized app (same CDHash)" check test "$(cdhash "$ZA")" = "$(cdhash "$A")"
CHECK="zip: its app has the stapled ticket" check xcrun stapler validate "$ZA"
rm -rf "$z"
echo "=== latest-mac.yml"
# The yml names the files as GitHub serves them (orca-<version>-arm64-mac.zip), not as on disk.
for f in "$ZIP" "$DMG"; do
  case $f in *.dmg) suffix=.dmg ;; *) suffix=-mac.zip ;; esac
  sha=$(openssl dgst -sha512 -binary "$f" | base64)
  CHECK="latest-mac.yml: sha512 and size of the $suffix entry ($(basename "$f"))" check python3 -I -c '
import re, sys
text, suffix, sha, size = open(sys.argv[1]).read(), sys.argv[2], sys.argv[3], sys.argv[4]
m = [e for e in re.findall(r"- url: (\S+)\n\s+sha512: (\S+)\n\s+size: (\d+)", text) if e[0].endswith(suffix)]
assert len(m) == 1 and m[0][1:] == (sha, size)
if suffix == "-mac.zip":
    assert re.search(r"^path: " + re.escape(m[0][0]) + r"\nsha512: " + re.escape(sha) + "$", text, re.M)
' "$YML" "$suffix" "$sha" "$(stat -f %z "$f")"
  CHECK="$(basename "$f").blockmap" check test -s "$f.blockmap"
done
if [ "$fail" -eq 0 ]; then echo "result: PASS"; else echo "result: FAIL"; exit 1; fi
