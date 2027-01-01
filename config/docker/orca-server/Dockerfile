# Orca @dLux headless server: one container per Orca instance, all state in the /data volume.
# Build context: a folder with orca-server-linux-x64.tar.gz (from a fork release) and the files
# of this folder. See docs/fork/linux-server.md.
FROM ubuntu:24.04
LABEL org.opencontainers.image.source=https://github.com/dluxhu/orca

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash build-essential ca-certificates curl git gnupg jq less openssh-client procps \
    python3 ripgrep tini unzip xz-utils zip \
  && rm -rf /var/lib/apt/lists/*

# Node and npm for the agent CLIs (Orca itself runs on the Node inside its tarball).
COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
  && npm install -g @anthropic-ai/claude-code @openai/codex \
  && npm cache clean --force

ARG ORCA_TARBALL=orca-server-linux-x64.tar.gz
COPY ${ORCA_TARBALL} /tmp/orca-server.tar.gz
RUN mkdir -p /opt/orca \
  && tar -xzf /tmp/orca-server.tar.gz -C /opt/orca --strip-components=1 \
  && rm /tmp/orca-server.tar.gz \
  && ln -s /opt/orca/bin/orca-ide /usr/local/bin/orca \
  && orca --version

# A new fork release means a new image tag, so the in-server updater stays off. Root-owned and
# not group/world-writable, as the policy reader requires.
RUN mkdir -p /etc/orca && printf '{ "disableUpdates": true }\n' > /etc/orca/managed-policy.json \
  && chmod 644 /etc/orca/managed-policy.json

# uid 1000 like the image's default user; the home is in the volume, so agent logins persist.
RUN userdel -r ubuntu 2>/dev/null || true; \
  useradd --uid 1000 --create-home --home-dir /data/home --shell /bin/bash orca \
  && mkdir -p /data/orca && chown -R orca:orca /data

COPY entrypoint.sh /usr/local/bin/orca-server-entrypoint
USER orca
ENV HOME=/data/home \
  ORCA_USER_DATA_PATH=/data/orca \
  ORCA_PORT=6768 \
  ORCA_BIND=0.0.0.0 \
  DISABLE_AUTOUPDATER=1
WORKDIR /data/home
VOLUME /data
EXPOSE 6768
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/orca-server-entrypoint"]
