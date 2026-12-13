# Deploys the Averion multiplayer server, which hosts the world's
# authoritative state AND serves the game HTML (the player
# client at `/`, the dev client at `/dev` — see game-client/build.mjs). One
# deploy gives a permanent URL: both players just open it (the connect overlay
# auto-fills the same-origin wss://). Production requires PostgreSQL, hardened
# runtime grants, authentication and the host recovery preflight; incomplete
# configuration refuses startup, including a bare docker run of this image.
#
#   bash deploy/launch.sh --build   # after provisioning deploy/server.env
#   See deploy/README.md for the supported production deployment.
#
# Multi-stage: a full node:26-slim builder installs deps and bakes the game client HTML,
# then a distroless runtime carries only the installed /app and runs `node` as non-root.
# Distroless drops the entire Debian userland (perl, pam, bsdutils, gpg, apt, …) that the
# Node-only server never touches — that base-OS layer was the source of nearly all the
# `trivy image` MEDIUM CVEs (audit SD-5.1 / F-15). It has no shell or package manager,
# which also removes the npm/corepack tooling the old single-stage image had to delete.
#
# Runtime note: the server bundle is BAKED AT BUILD TIME (see the bundle step below) and
# the runtime stage runs it directly — so the image ships no esbuild and no dev toolchain.
# The only write the running container needs is playtest-logs/ (event JSONL); that dir is
# pre-created in the builder and the tree is owned by the non-root user.

# ---- Stage 1: build (full toolchain) ----
# Both FROM lines are digest-pinned (audit F-15 / CWE-1357): a tag is mutable, a digest
# names the exact multi-arch index that was reviewed. To bump: re-resolve the tag's
# current digest (Docker Hub API `/v2/repositories/library/node/tags/26-slim` for node;
# `gcr.io/v2/distroless/nodejs22-debian13/manifests/nonroot` Docker-Content-Digest for
# distroless), update the digest + the refreshed-date below, and re-review .trivyignore.
# The dates live in these comments, not inline: a `#` after FROM's args would be parsed
# as extra arguments (Dockerfile comments only count at line start) and break the build.
# node:26-slim digest refreshed 2026-09-13 (SEC-40; the tag had moved on from the 2026-07
# pin). This stage is NOT shipped, so the bump closes nothing in `trivy image` — it keeps
# the builder off a stale base and the SEC-34 pin-vs-tag step quiet.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /app
# Node ≥25 no longer ships corepack in the distribution (the 22→26 bump, PR #106,
# silently broke this line — caught by the SEC-1 blocking trivy-image gate), so install
# it explicitly (version-pinned; it then fetches the exact pnpm from `packageManager`).
RUN npm install -g corepack@0.35.0 && corepack enable

# Install deps first (cached unless the lockfile/manifests change), then the source.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared-core/package.json packages/shared-core/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
COPY packages/action-layer/package.json packages/action-layer/
RUN pnpm install --frozen-lockfile

COPY . .
# Bake the player and dev HTML before adding the revision to the server bundle.
RUN pnpm run build:game

# Bake the server bundle HERE instead of at container startup. Two reasons, and the
# second one is the important one:
#   1. Startup gets shorter and deterministic — no transpile on every boot.
#   2. It removes esbuild from the RUNTIME requirements, which is what finally lets the
#      dev-toolchain drop below happen. The root package.json has NO production
#      dependencies at all — esbuild, typescript, eslint, vitest and prettier are all
#      devDependencies — so as long as the server needed esbuild to boot, the image had
#      to ship the whole dev toolchain into production.
# What made this concrete: TypeScript 7 started shipping a NATIVE Go-compiled tsc, and
# Trivy found Go CVEs inside our production image, in
# `node_modules/.pnpm/@typescript+typescript-linux-x64/.../tsc` (blocked PR #489). The
# vulnerability was in a compiler that has no business being in production at all.
# Drop devDependencies from the tree that gets copied into the runtime stage: re-resolve
# node_modules with --prod, which removes the root's toolchain (esbuild, typescript,
# eslint, vitest, prettier, …) and keeps every workspace project's real dependencies —
# `packages/server`'s ws/pg/fastify (left external by the bundle) plus @fastify/rate-limit,
# jose and web-push, which the bundle inlines but whose native/optional parts resolve at
# runtime. The baked HTML and the bundle itself are untouched.
#
# NOT `pnpm prune --prod`, which is the obvious choice and is wrong here: `prune` operates
# on ONE project, so at the workspace root it rewrites the modules layout with only the
# root importer included and leaves every packages/*/node_modules EMPTY. The image still
# builds and Trivy still scans it clean — nothing runs the server — but the container dies
# at boot on `Cannot find module 'ws'`. `install --prod` covers all importers.
#
# CI=true is load-bearing, not decoration: this purges node_modules, and pnpm 10 asks for
# interactive confirmation first. `docker build` has no TTY, so pnpm refuses outright
# (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY) and the build dies here. The variable is
# scoped to this install command so it cannot change the other build commands.
# SE-3.5: S3 belongs to the independent backup job, not the game runtime image.
# Pre-create the runtime directories before the ownership transfer below.
ARG GIT_SHA
RUN GIT_SHA=${GIT_SHA} node game-client/bundle-netserver.mjs \
  && CI=true pnpm --filter '!@void/backup-repository' install --prod --frozen-lockfile --ignore-scripts \
  && mkdir -p playtest-logs ruleset-keys report-data report-intake \
  && chmod 0700 playtest-logs ruleset-keys report-data report-intake

# ---- Stage 2: runtime (distroless, no shell, non-root by default) ----
# Refreshed 2026-12-13. Node 22.24.0 is the December security release.
# The pinned base now supplies the security revisions of libc6, libssl3t64,
# zlib1g, libzstd1 and ca-certificates directly on all five architectures.
# Recheck package versions, the CA smoke and Trivy when refreshing this digest.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533 AS runtime
# Bring the app (source + prod-only node_modules + baked HTML + the pre-built server
# bundle) and hand the tree to the non-root user so the one runtime write left
# (playtest-logs) succeeds. node_modules uses pnpm's relative symlink layout, so copying
# all of /app keeps the links valid.
COPY --from=build --chown=65532:65532 /app /app
WORKDIR /app
USER 65532:65532

ENV HOST=0.0.0.0
ENV PORT=8788
# A bare docker run must not accidentally publish the unauthenticated dev harness.
# Isolated smoke tests explicitly override PROD=0 and publish only on loopback.
ENV PROD=1
ENV RULESET_KEY_FILE=/app/ruleset-keys/key
ENV RULESET_CACHE_DIR=/app/rulesets
LABEL io.moongame.ruleset-format="1"
# Node's embedded Mozilla roots still include a root removed by DSA-6572-1.
# Use ONLY the patched OpenSSL store, rather than adding it to the bundled roots.
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
# ZTP-1.1: the commit this image was built from, reported by GET /health so the running
# build is visible without logging into the host. image.yml passes it; a local build
# leaves it empty and /health simply omits the field. Declared this late on purpose: an
# ARG invalidates the cache of every layer after it, and here nothing follows but metadata.
ARG GIT_SHA=""
ENV GIT_SHA=${GIT_SHA}
EXPOSE 8788
# Liveness probe (Trivy DS026). Distroless has no shell or curl, so the probe is
# exec-form node hitting the server's own contentless GET /health. It reads $PORT the
# same way the server does, so a platform-injected PORT moves both together.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD ["/nodejs/bin/node", "deploy/healthcheck.mjs"]
# Apply this to every default container command, including one-off migration jobs.
ENTRYPOINT ["/nodejs/bin/node", "--use-openssl-ca"]
# Runs the PRE-BUILT bundle, not game-client/netserver.mjs: that one bundles on startup and
# therefore needs esbuild, which no longer ships in this image. The bundle reads $PORT the
# same way (platforms like Render/Fly inject their own).
CMD ["packages/server/dist/proto-server.mjs"]
