#!/usr/bin/env bash
# Runs `orca serve --supervise` for this container's one Orca instance, or the given command.
#   ORCA_PORT (6768), ORCA_BIND (0.0.0.0 inside the container), ORCA_PAIRING_ADDRESS (the host's
#   private address, e.g. its NetBird IP). Public client addresses are always refused.
set -euo pipefail
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then
  exec "$@"
fi
mkdir -p "$HOME" "$ORCA_USER_DATA_PATH" || {
  echo "orca-server: /data is not writable by uid $(id -u); chown the volume to 1000:1000" >&2
  exit 1
}
args=(serve --supervise --refuse-public --port "$ORCA_PORT" --bind "$ORCA_BIND")
[ -n "${ORCA_PAIRING_ADDRESS:-}" ] && args+=(--pairing-address "$ORCA_PAIRING_ADDRESS")
exec orca "${args[@]}" "$@"
