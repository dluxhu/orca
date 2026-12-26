#!/usr/bin/env bash
# Proves the image on a Linux x64 host: the container serves, a client on the host pairs with it
# (orca pair + orca environment add), runs a command in a worktree terminal there, and the pairing
# and data survive a container recreate. Then: only one server ever runs on one data volume.
#   smoke.sh <image> <orca-server-linux-x64.tar.gz>
set -euo pipefail
image=$1 tarball=$2
work=$(mktemp -d)
name=orca-smoke-$$ volume=orca-smoke-$$
cleanup() {
  docker logs "$name" >"$work/container.log" 2>&1 || true
  docker rm -f "$name" "$name-a" "$name-b" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  echo "::group::container log (last 80 lines)"; tail -n 80 "$work/container.log" || true; echo "::endgroup::"
}
trap cleanup EXIT
fail() { echo "FAIL $*" >&2; exit 1; }

# The host side is a second Orca profile from the same tarball, as a paired Mac's Orca would be.
mkdir -p "$work/client-install" "$work/client"
tar -xzf "$tarball" -C "$work/client-install" --strip-components=1
client() { ORCA_USER_DATA_PATH="$work/client" "$work/client-install/bin/orca-ide" "$@"; }

start() {
  docker run -d --name "$name" -v "$volume:/data" -p 127.0.0.1:6768:6768 \
    -e ORCA_PAIRING_ADDRESS=127.0.0.1 "$image" >/dev/null
  for _ in $(seq 1 90); do
    if docker exec "$name" orca status --json 2>/dev/null | jq -e '.result.runtime.state == "ready"' >/dev/null; then
      return 0
    fi
    sleep 2
  done
  fail "the container did not report a ready runtime"
}

start
echo "PASS container serves: $(docker exec "$name" orca --version)"
docker exec "$name" sh -c 'claude --version && codex --version && git --version && node --version'
docker exec "$name" sh -c 'stat -c "%U %a" /etc/orca/managed-policy.json' | grep -qx 'root 644' ||
  fail "managed policy file is not root 644"

link=$(docker exec "$name" orca pair --address 127.0.0.1 --json | jq -r '.result.pairingUrl')
[ -n "$link" ] && [ "$link" != null ] || fail "orca pair printed no link"
client environment add --name nas --pairing-code "$link" --json >/dev/null
client --environment nas status --json | jq -e '.result.runtime.state == "ready"' >/dev/null ||
  fail "paired client does not see a ready runtime"
echo "PASS orca pair + orca environment add; the client sees the container's runtime ready"

docker exec "$name" sh -c 'git init -q /data/home/demo && cd /data/home/demo &&
  git -c user.name=smoke -c user.email=smoke@example.invalid commit -q --allow-empty -m init'
client --environment nas repo add --path /data/home/demo --json >"$work/repo.json" || { cat "$work/repo.json"; fail "repo add"; }
client --environment nas worktree create --repo path:/data/home/demo --name smoke --json >"$work/wt.json" ||
  { cat "$work/wt.json"; fail "worktree create"; }
wt=$(jq -r '.result.worktree.id // .result.id // empty' "$work/wt.json")
[ -n "$wt" ] || { cat "$work/wt.json"; fail "no worktree id"; }
client --environment nas terminal create --worktree "id:$wt" --command 'claude --version; codex --version; pwd' \
  --json >"$work/term.json" || { cat "$work/term.json"; fail "terminal create"; }
term=$(jq -r '.result.terminal.handle // .result.handle // empty' "$work/term.json")
[ -n "$term" ] || { cat "$work/term.json"; fail "no terminal handle"; }
out=""
for _ in $(seq 1 30); do
  out=$(client --environment nas terminal read --terminal "$term" --json || true)
  echo "$out" | grep -q 'Claude Code' && echo "$out" | grep -q 'codex' && break
  sleep 2
done
echo "$out" | grep -q 'Claude Code' || { echo "$out"; fail "the worktree terminal did not run the agent CLIs"; }
echo "PASS a paired client ran claude/codex in a worktree terminal on the container"

docker rm -f "$name" >/dev/null
start
client --environment nas status --json | jq -e '.result.runtime.state == "ready"' >/dev/null ||
  fail "pairing did not survive the container recreate"
client --environment nas worktree list --json | grep -q smoke || fail "the worktree did not survive the recreate"
echo "PASS a recreated container keeps the pairing and the worktree"

# Two servers writing one volume destroy its data. These start the server program itself, without
# the checks `orca serve` makes before it, so the lock alone must hold.
direct='exec /opt/orca/runtimes/node-*/bin/node /opt/orca/orcad/orcad-server.js --port 6768'
create_direct() { docker create --name "$1" -v "$volume:/data" -e ORCA_USER_DATA=/data/orca "$image" sh -c "$direct" >/dev/null; }
nonce() { docker run --rm --entrypoint jq -v "$volume:/data" "$image" -r .nonce /data/orca/orcad.lock; }
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ]; }
refused() { ! running "$1" && docker logs "$1" 2>&1 | grep -q 'orcad_instance_lock_'; }
settle() { for _ in $(seq 1 60); do "$@" && return 0; sleep 1; done; return 1; }

for state in running paused; do
  held=$(nonce)
  [ "$state" = running ] || docker pause "$name" >/dev/null
  create_direct "$name-a"; docker start "$name-a" >/dev/null
  settle refused "$name-a" || { docker logs "$name-a"; fail "a second server started beside a $state one"; }
  [ "$(nonce)" = "$held" ] || fail "a second server took the lock of a $state one"
  [ "$state" = running ] || docker unpause "$name" >/dev/null
  docker rm -f "$name-a" >/dev/null
done
client --environment nas status --json | jq -e '.result.runtime.state == "ready"' >/dev/null ||
  fail "the first server did not keep serving"
echo "PASS a second server is refused while the first runs or is paused"

one_won() { { running "$name-a" && refused "$name-b"; } || { running "$name-b" && refused "$name-a"; }; }
docker kill "$name" >/dev/null
for round in $(seq 1 8); do
  dead=$(nonce)
  create_direct "$name-a"; create_direct "$name-b"
  docker start "$name-a" >/dev/null & docker start "$name-b" >/dev/null & wait
  settle one_won || { docker logs "$name-a"; docker logs "$name-b"; fail "round $round: not exactly one of two replacements runs"; }
  winner=$name-a; running "$winner" || winner=$name-b
  ready() { docker logs "$winner" 2>&1 | grep -q 'Orca server ready'; }
  settle ready || { docker logs "$winner"; fail "round $round: the winner does not serve"; }
  one_won || fail "round $round: the winner stopped"
  [ "$(nonce)" != "$dead" ] || fail "round $round: the killed server's lock is still there"
  docker rm -f "$name-a" "$name-b" >/dev/null
done
echo "PASS of two replacements started together after a kill, exactly one runs (8 rounds)"
