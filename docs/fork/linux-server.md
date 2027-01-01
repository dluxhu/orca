# Orca @dLux headless server in Docker (Linux x64)

One container runs one Orca instance (`orca serve --supervise`). A Mac's Orca pairs with it over
a private network (LAN, NetBird, Tailscale) and runs agents in worktrees there.

## What each fork release has

The workflow `.github/workflows/fork-server-release.yml` runs on the release branch before the release
is published. It builds the server-only tarballs (every patch, like the macOS app), builds the image
and proves it (`config/docker/orca-server/smoke.sh`: pairing, a worktree terminal that runs `claude`
and `codex`, a container recreate after a kill, a refused second server). Only then the release goes
out, with:

- `orca-server-linux-x64.tar.gz`, `orca-server-linux-arm64.tar.gz`, `orca-server-sha256sums.txt`
- the image `ghcr.io/dluxhu/orca-server:<base>-dlux.<N>` (and `:latest`). A Docker tag cannot have a
  `+`, so the image of `1.4.329+dlux.1` is `ghcr.io/dluxhu/orca-server:1.4.329-dlux.1`. The server in
  it reports `1.4.329+dlux.1`.

For an older tag: `gh workflow run fork-server-release.yml -R dluxhu/orca --ref <tag> -f tag=<tag>`
(the tag must contain the workflow).

## The image

`config/docker/orca-server/Dockerfile`: ubuntu:24.04, the tarball in `/opt/orca` (`orca` on
`PATH`), git, Node 24 and npm, the Claude Code and Codex CLIs, build-essential, python3, tini.

- All state is in the `/data` volume: `/data/orca` (Orca's data: pairing, bots, settings) and
  `/data/home` (the home folder: agent logins, git config, SSH keys, repos). The user is `orca`,
  uid 1000. A bind mount must be owned by 1000:1000.
- Environment: `ORCA_PORT` (6768), `ORCA_BIND` (0.0.0.0 inside the container),
  `ORCA_PAIRING_ADDRESS` (the address clients dial, for example the host's NetBird IP).
  Serve always runs with `--refuse-public`: clients from public addresses are refused.
- The in-server updater is off (`/etc/orca/managed-policy.json` has `disableUpdates`), and so is
  Claude Code's (`DISABLE_AUTOUPDATER=1`). A new fork release means a new image tag. Without that
  policy file, a server from 1.4.329 on updates itself from the fork's releases when it is quiet.

## Build it yourself

```sh
tag=v1.4.329+dlux.1
gh release download "$tag" -R dluxhu/orca -p 'orca-server-linux-x64.tar.gz' -p orca-server-sha256sums.txt
sha256sum -c --ignore-missing orca-server-sha256sums.txt
cp orca-server-linux-x64.tar.gz config/docker/orca-server/
version=${tag#v}
docker build -t "orca-server:${version/+/-}" config/docker/orca-server
```

## Run one instance

Publish the port only on the private address, never on `0.0.0.0` of the host:

```sh
NB=100.x.y.z   # the host's NetBird address
docker run -d --name orca-a --restart unless-stopped \
  -v orca-a:/data -p "$NB:6768:6768" -e ORCA_PAIRING_ADDRESS="$NB" \
  ghcr.io/dluxhu/orca-server:1.4.329-dlux.1
```

A second instance: another name, volume and port, the same inside and outside
(`--name orca-b -v orca-b:/data -e ORCA_PORT=6769 -p "$NB:6769:6769"`).

## Pair it from the Mac

```sh
docker exec orca-a orca pair --address "$NB"      # prints an orca://pair link
# on the Mac:
orca environment add --name nas-a --pairing-code 'orca://pair?...'
orca --environment nas-a status
```

Or paste the link in Orca: Settings → Remote Orca Servers → Add Server. `orca pair devices` and
`orca pair revoke <id>` (in the container) list and remove paired clients.

## Sign in the agents

```sh
docker exec -it orca-a claude          # /login, then quit
docker exec -it orca-a codex login --device-auth
docker exec -it orca-a bash            # git config, ssh-keygen, clone repos into /data/home
```

The logins are in `/data/home`, so they survive a recreate.

## Update

```sh
docker pull ghcr.io/dluxhu/orca-server:<new image tag>
docker stop -t 30 orca-a && docker rm orca-a
docker run -d --name orca-a ... ghcr.io/dluxhu/orca-server:<new image tag>   # same volume and flags
```

The pairing, bots, logins and repos stay. Running agents stop with the container.

Stop with 30 seconds of grace (`stop_grace_period: 30s` in Compose), so the server ends cleanly.

## A server that does not start after a kill

One data folder has one server; a second one is refused. After a kill (`docker rm -f`, out of memory)
the next container takes over by itself (from 1.4.323-dlux.2), when `/data` is on a local disk of the
machine and mounted the same way. A server killed in its first moment, about a second after its start,
leaves a lock that no start takes over. Then, by hand:

1. Stop every container that uses this data, and check with `docker ps` that none runs.
2. Delete `orcad.lock` in Orca's data folder (`/data/orca` in the container).
3. Start one container.

Never delete the lock while a server may still run: two servers on the same data can lose it.

## Known issues

**A killed container leaves an entry in `.profile-state-access/participants`** (in Orca's data folder,
`/data/orca`). A later container cannot prove that the killed server ended, so the entry stays.

- Not blocked: the server starts and runs as usual.
- Blocked, until the entry is gone: the commands that need the data for themselves while the server is
  stopped. These are `orca profile state rollback` (every form, also `--repair`) and
  `orca agent hooks on|off`. They stop with "Profile state is in use or its owner is unverifiable" and
  name the entry. They change nothing.

The way out by hand:

1. Stop every container that uses this data, and check with `docker ps` that none runs.
2. Delete everything inside `/data/orca/.profile-state-access/participants`, but keep the folder.
3. Run the command again, then start one container.

If the container is killed during such a command, `.profile-state-access/maintenance` can stay, and then
no server starts. Do step 1, delete that `maintenance` folder, and start one container.

## Back up the volume

Stop the container so the data is consistent, then archive the volume:

```sh
docker stop orca-a
docker run --rm -v orca-a:/data -v "$PWD:/backup" ubuntu:24.04 tar -czf /backup/orca-a-$(date +%F).tgz -C / data
docker start orca-a
```

Restore: `docker run --rm -v orca-a:/data -v "$PWD:/backup" ubuntu:24.04 tar -xzf /backup/<file> -C /`.
The archive holds the agents' logins and Orca's pairing keys: keep it private.

## Not covered

Fork profiles on Linux (one container per instance instead), computer use, browser panes, and
Playwright browsers in the image.
