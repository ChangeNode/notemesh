# Build stage
# trixie (not bookworm): better-sqlite3 v13's linux prebuilds need glibc >= 2.38.
FROM node:24-trixie-slim AS build
WORKDIR /app
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Runtime stage
FROM node:24-trixie-slim
WORKDIR /app
# The ob CLI is spawned as a child process (not bundled by the server build),
# so install it globally in the runtime image. Keep the version pinned in
# lockstep with package.json.
# git + git-lfs are for the git sync backend. LFS matters even though notemesh
# never writes binaries: cloning an LFS-backed vault without it yields ~130-byte
# pointer files in place of every attachment, which contain no NUL bytes and so
# read as text — the server would hand those to a model as if they were images.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git git-lfs ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && git lfs install --system
RUN npm install -g obsidian-headless@0.0.14
# rclone is for the rclone sync backend (bisync to Dropbox, OneDrive, S3, B2,
# WebDAV, SFTP and the rest). Pinned and checked against the release's
# SHA256SUMS rather than taken from Debian, whose package lags by years and
# predates the bisync flags the backend depends on (--recover, --max-lock and
# --conflict-resolve arrived in 1.66).
ARG NM_RCLONE_RELEASE=1.76.1
ARG TARGETARCH
RUN set -eu; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in \
      amd64) sum=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31 ;; \
      arm64) sum=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698 ;; \
      *) echo "no rclone checksum for $arch" >&2; exit 1 ;; \
    esac; \
    apt-get update && apt-get install -y --no-install-recommends curl unzip; \
    zip="rclone-v${NM_RCLONE_RELEASE}-linux-${arch}.zip"; \
    curl -fsSLo "/tmp/$zip" "https://downloads.rclone.org/v${NM_RCLONE_RELEASE}/$zip"; \
    echo "$sum  /tmp/$zip" | sha256sum -c -; \
    unzip -q "/tmp/$zip" -d /tmp/rclone; \
    install -m 0755 "/tmp/rclone/rclone-v${NM_RCLONE_RELEASE}-linux-${arch}/rclone" /usr/local/bin/rclone; \
    rm -rf /tmp/rclone "/tmp/$zip"; \
    apt-get purge -y curl unzip && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*; \
    rclone version
COPY --from=build /app/.output ./.output
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
# The server runs as the image's unprivileged `node` user (see the
# entrypoint), so a compromise of the process — the class of thing the
# frontmatter parser fix in 1.2.0 closed — does not hand out root in the
# container. /app stays owned by root and read-only to node; only DATA_DIR
# is writable. HOME is node's own, not root's: git reads ~/.gitconfig and
# would refuse to run against a home it cannot open.
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    HOME=/home/node
EXPOSE 3000
# tini as PID 1, node as its child. PID 1 is expected to reap orphaned
# processes; node only ever waits on its own direct children. This server
# spawns a lot of children — the ob sync daemon, every git call under a 120 s
# timeout — and kills them individually, so their grandchildren (git-remote-https,
# LFS filters, the sh credential helper) are orphaned onto PID 1 whenever a
# parent is killed mid-flight. Under node they were never reaped: one zombie per
# timeout, accumulating for the life of the container until PID exhaustion
# stopped spawn() and sync with it. Docker's --init does the same thing but is
# a runtime flag Railway does not expose, so it is baked in.
# The entrypoint runs as root under tini only long enough to make DATA_DIR
# writable by node, then drops privileges for the command.
ENTRYPOINT ["tini", "--", "/app/docker-entrypoint.sh"]
CMD ["node", ".output/server/index.mjs"]
