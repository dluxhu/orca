#!/usr/bin/env bash
# Self-test of the release helpers: the merge plan from a PATCHES.md, merge.sh with an explicit
# merge base and with a source's old head as base, and combine.sh's conflict rules. Run: config/scripts/fork/release-tools/release.test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "${TMPDIR:-/tmp}/release-test.XXXXXX")
trap 'rm -rf "$root"' EXIT
export GIT_AUTHOR_NAME=test GIT_COMMITTER_NAME=test
export GIT_AUTHOR_EMAIL=1+test@users.noreply.github.com GIT_COMMITTER_EMAIL=1+test@users.noreply.github.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
failures=0
expect() { # <name> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "ok $1"; else echo "FAIL $1"; diff <(echo "$2") <(echo "$3") || true; failures=$((failures + 1)); fi
}

# 1. The plan: each branch after its bases (a glue branch listed before its second base moves
#    after it); a cell with "(+ ...)" names extra bases.
cat >"$root/PATCHES.md" <<'MD'
## Release order

1. `dlux/a` - root.
2. `dlux/glue` - glue of a and b.
3. `dlux/b` - root.
4. `dlux/c` - on b.
5. `dlux/setup` - on a and c.

| Branch | Base | Kind |
| --- | --- | --- |
| `dlux/a` | `upstream-stable` | x |
| `dlux/glue` | `dlux/a` + `dlux/b` | glue |
| `dlux/b` | `upstream-stable` | x |
| `dlux/c` | `dlux/b` | x |
| `dlux/setup` | `upstream-stable` (+ `dlux/a`, `dlux/c`) | x |
MD
got=$(PATCHES_FILE="$root/PATCHES.md" bash -c '. "$1/lib.sh"; merge_plan' _ "$here")
expect "merge plan order" "a
b
c b
setup a c
glue a b" "$got"
got=$(PATCHES_FILE="$root/PATCHES.md" bash -c '. "$1/lib.sh"; release_order | tr "\n" " "' _ "$here")
expect "release order" "a glue b c setup " "$got"
printf '| `dlux/d` | `dlux/missing` | x |\n6. `dlux/d` - on missing.\n' >>"$root/PATCHES.md"
if PATCHES_FILE="$root/PATCHES.md" bash -c '. "$1/lib.sh"; merge_plan' _ "$here" >/dev/null 2>&1; then
  echo "FAIL a base outside the release order is refused"; failures=$((failures + 1))
else echo "ok a base outside the release order is refused"; fi

# 2. merge.sh with base = old tag: the new tag is on its own release line, without the old tag's
#    stable-only commit. The merge keeps the branch change and takes the new tag's file.
repo=$root/repo
git init -q -b main "$repo"
cd "$repo"
printf 'one\n' >f.txt; printf 'x\n' >g.txt; git add .; git commit -q -m base
git checkout -q -b line1; printf 'one-stable\n' >f.txt; git commit -qam stable-only; git tag v1.0.0
git checkout -q main; printf 'x2\n' >g.txt; git commit -qam upstream; git tag v1.1.0
git checkout -q -b dlux/p v1.0.0; printf 'p\n' >p.txt; git add p.txt; git commit -q -m patch
git init -q --bare "$root/origin.git"; git remote add origin "$root/origin.git"; git push -q origin dlux/p
git fetch -q origin
"$here/merge.sh" p "$repo" v1.1.0@v1.0.0 >/dev/null
expect "merge keeps the patch" "p" "$(cat p.txt)"
expect "merge takes the new tag's change" "x2" "$(cat g.txt)"
expect "merge drops the old stable-only commit" "one" "$(cat f.txt)"
expect "merge has two parents" "2" "$(git rev-list --parents -n1 HEAD | wc -w | awk '{print $1 - 1}')"
expect "a contained source is skipped" "contains v1.1.0: dlux/p" "$("$here/merge.sh" p "$repo" v1.1.0@v1.0.0)"

# 3. A glue branch g merges a and s, which change the same line, and holds the resolution. After
#    x (the base of both) moves and a and s merge it, g merges a, then s. git's own merge base of
#    g and s is then x's new head, and the merge would conflict on the resolved line; merge.sh
#    takes s's old head as base.
# g: git with a commit time one minute after the last one, so x's new head is the newest base.
t=1700000000
g() { t=$((t + 60)); GIT_COMMITTER_DATE="@$t +0000" GIT_AUTHOR_DATE="@$t +0000" git "$@"; }
git checkout -q -b dlux/x v1.0.0; printf 'base\n' >h.txt; git add h.txt; g commit -q -m x
git checkout -q -b dlux/a; printf 'a\n' >h.txt; g commit -qam a
git checkout -q -b dlux/s dlux/x; printf 's\n' >h.txt; g commit -qam s
git checkout -q -b dlux/g dlux/a; g merge -q dlux/s >/dev/null 2>&1 || true
printf 'a+s\n' >h.txt; git add h.txt; g commit -q --no-edit
git checkout -q dlux/x; printf 'x2\n' >x.txt; git add x.txt; g commit -q -m x2
for b in a s; do git checkout -q dlux/$b; g merge -q --no-edit dlux/x; done
git checkout -q dlux/g
git push -q origin dlux/g dlux/x dlux/a dlux/s; git fetch -q origin
if "$here/merge.sh" g "$repo" dlux/a dlux/s >/dev/null; then
  expect "criss-cross: the resolution stays" "a+s" "$(cat h.txt)"
  expect "criss-cross: the base's new change arrives" "x2" "$(cat x.txt)"
else
  echo "FAIL criss-cross merge conflicted"; failures=$((failures + 1))
fi

# 4. combine.sh: what it may settle without a person, and where it must stop.
combine() { PATCHES_FILE="$root/order.md" "$here/combine.sh" v2.0.0 "$repo" 2>/dev/null | sed 's/^combined .*/combined/'; }
order() { { echo '## Release order'; for b in "$@"; do echo "1. \`dlux/$b\` - x."; done; } >"$root/order.md"; }
git config rerere.enabled true
git checkout -q --orphan line2; git rm -rqf .; printf 'tag\n' >k.txt; git add k.txt; git commit -q -m two; git tag v2.0.0
# a: the tag never had n.txt; one branch changes it, the other deletes it.
git checkout -q -b dlux/n v2.0.0; printf 'n\n' >n.txt; git add n.txt; git commit -q -m n
git checkout -q -b dlux/ndel; git rm -q n.txt; git commit -q -m ndel
git checkout -q dlux/n; printf 'n2\n' >n.txt; git commit -qam n2
order n ndel
expect "combine: a deleted file that another branch changed stops" "merged n
CONFLICT ndel:
n.txt" "$(combine)"
git reset -q --hard
order ndel n
expect "combine: a changed file that another branch deleted stops" "merged ndel
CONFLICT n:
n.txt" "$(combine)"
git reset -q --hard
# b: k.txt of dlux/same is as the tag has it, but its merge base with dlux/k has another version.
git checkout -q -b old v2.0.0; printf 'old\n' >k.txt; git commit -qam old
git checkout -q -b dlux/k; printf 'k\n' >k.txt; git commit -qam k
git checkout -q -b dlux/same old; printf 'tag\n' >k.txt; git commit -qam same
order k same
expect "combine: a file as the tag has it keeps the combined version" "merged k
merged same (rerere)
combined" "$(combine)"
expect "combine: the kept version is the other branch's" "k" "$(cat k.txt)"
expect "combine: the kept version is recorded for build-release.sh" "1" "$(find .git/rr-cache -name 'postimage*' | wc -l | tr -d ' ')"
# c: two real changes stop once; the fix is recorded and replayed.
for b in r1 r2; do git checkout -q -b dlux/$b v2.0.0; printf '%s\n' "$b" >k.txt; git commit -qam $b; done
order r1 r2
expect "combine: two changes of one line stop" "merged r1
CONFLICT r2:
k.txt" "$(combine)"
printf 'r1+r2\n' >k.txt; git add k.txt; git commit -q --no-edit 2>/dev/null
expect "combine: a recorded resolution is replayed" "merged r1
merged r2 (rerere)
combined" "$(combine)"
expect "combine: the replayed text is the fix" "r1+r2" "$(cat k.txt)"

# d: VERSION puts the fork version into package.json, as build-release.sh does.
git checkout -q v2.0.0; printf '{\n  "version": "2.0.0",\n  "x": "2.0.0"\n}\n' >package.json; git add package.json; git commit -q -m pkg; git tag -f v2.0.0 >/dev/null
order k
expect "combine: VERSION is stamped" "merged k
combined" "$(VERSION=2.0.0+dlux.1 combine)"
expect "combine: only the version line changes" '{
  "version": "2.0.0+dlux.1",
  "x": "2.0.0"
}' "$(cat package.json)"

[ $failures -eq 0 ] && echo "release.test.sh: all passed" || { echo "release.test.sh: $failures failed"; exit 1; }
