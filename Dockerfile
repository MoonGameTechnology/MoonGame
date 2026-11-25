# Deploys the Void Dominion playable multiplayer server, which hosts the world's
# authoritative state AND serves the game HTML (the player
# client at `/`, the dev client at `/dev` — see prototype/build.mjs). One
# deploy gives a permanent URL: both players just open it (the connect overlay
# auto-fills the same-origin wss://). Production requires PostgreSQL, hardened
# runtime grants, authentication and the host recovery preflight; incomplete
# configuration refuses startup, including a bare docker run of this image.
#
#   bash deploy/launch.sh --build   # after provisioning deploy/server.env
#   See deploy/README.md for the supported production deployment.
#
# Multi-stage: a full node:26-slim builder installs deps and bakes the prototype HTML,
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
FROM node:26-slim@sha256:ec7758ee051e457b468b32bde57b0879010b325bb9862718e9615225ce4aaae1 AS build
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
# The base is behind on libc6. Stage Debian's fixed deb13u5 separately (SEC-39/SEC-44): apt
# fetches the pinned version and accepts it only against Debian's signed index (this
# digest-pinned builder's keyring); package, version and architecture are re-checked
# before extraction; no package scripts run.
RUN node deploy/runtime/prepare-libc.mjs /runtime-libc
# Same for libssl3t64 deb13u2 (SEC-42): the pinned deb13u3, same apt check.
RUN node deploy/runtime/prepare-libssl.mjs /runtime-libssl
# Same for zlib1g +b1 (SEC-43): the pinned deb13u1 fixes CVE-2026-76844/85091 (HIGH) and
# CVE-2026-27171 (MEDIUM), accepted only against Debian's signed index; no package scripts run.
RUN node deploy/runtime/prepare-zlib.mjs /runtime-zlib
# Same for libzstd1 (SEC-45): the pinned deb13u1 fixes CVE-2026-124851, accepted only
# against Debian's signed index; no package scripts run.
RUN node deploy/runtime/prepare-zstd.mjs /runtime-zstd
# DSA-6572-1 removes compromised roots. Rebuild the bundle from Debian's signed,
# version-pinned archive; do not inherit the builder's extra/local trust anchors.
RUN node deploy/runtime/prepare-ca.mjs /runtime-ca
RUN pnpm run prototype # bake dist/void-dominion{,-player}.html (player at /, dev at /dev)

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
ARG GIT_SHA
RUN GIT_SHA=${GIT_SHA} node prototype/bundle-netserver.mjs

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
# scoped to this one RUN so it cannot change how any other step behaves.
# SE-3.5: S3 belongs to the independent backup job, not the game runtime image.
RUN CI=true pnpm --filter '!@void/backup-repository' install --prod --frozen-lockfile --ignore-scripts

# Pre-create the dir the server writes at runtime so it exists (and, after the
# COPY --chown below, is owned by the non-root user): playtest-logs/ (event JSONL).
# packages/server/dist/ already exists — the bundle above lives there.
RUN mkdir -p playtest-logs ruleset-keys report-data report-intake && chmod 0700 playtest-logs ruleset-keys report-data report-intake

# ---- Stage 2: runtime (distroless, no shell, non-root by default) ----
# The :nonroot tag runs as uid 65532. Base is nodejs22-**debian13** (trixie): upstream
# deprecated the nodejs*-debian12 repos (their digests carry deprecated-public-image-*
# tags; last rebuild 2026-02), so debian12 is frozen with the libssl3/libc6 CVEs Trivy
# flags — debian13 is the actively rebuilt line with current trixie-security packages.
# Digest-pinned like the build stage (bump procedure in the Stage 1 comment);
# nodejs22-debian13:nonroot digest refreshed 2026-09-08 (SEC-34) and re-checked against the
# tag on 2026-09-13 (SEC-40) — upstream has not rebuilt, so the pin is still the newest.
# Read from its amd64 package inventory on 2026-09-13: libssl3t64 3.5.7-1~deb13u2,
# libc6 2.41-12+deb13u3. The former already fixes the old openssl ignore group.
# SEC-39 overlays the complete Debian libc6 package plus its inventory (deb13u4 fixed
# CVE-2026-5450/5928; SEC-44 moved it to deb13u5 for 13 more glibc findings, 2026-11-21),
# keeping the runtime shell/package-manager free.
# SEC-42 overlays the complete Debian libssl3t64 3.5.7-1~deb13u3 package too (13 fixable
# openssl CVEs, two HIGH), verified by apt against Debian's signed index instead of a repo
# hash. On 2026-09-30 the tag already pointed at a rebuild (sha256:5ef534d3…) with libc6
# deb13u4 but still libssl3t64 deb13u2 — a bump alone would not have closed them.
# SEC-43 overlays zlib1g 1:1.3.dfsg+really1.3.1-1+deb13u1 the same way: the tag's newest
# rebuild (sha256:8ad9cc93…, checked 2026-11-07) still ships zlib1g +b1.
# SEC-45 overlays libzstd1 1.5.7+dfsg-1+deb13u1 the same way: the tag's newest rebuild
# (sha256:f991e86a…, checked 2026-11-25) still ships libzstd1 1.5.7+dfsg-1.
# On a base bump, compare actual package versions and remove each overlay once upstream
# includes its fix; a scan with old suppressions cannot establish that a CVE was fixed.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:4e4fb0ce55fd73901600796ef079a9490369d2515d7da31633a91608c82ca13b AS runtime
COPY --from=build /runtime-libc/ /
COPY --from=build /runtime-libssl/ /
COPY --from=build /runtime-zlib/ /
COPY --from=build /runtime-zstd/ /
COPY --from=build /runtime-ca/ /
# Bring the app (source + prod-only node_modules + baked HTML + the pre-built server
# bundle) and hand the tree to the non-root user so the one runtime write left
# (playtest-logs) succeeds. node_modules uses pnpm's relative symlink layout, so copying
# all of /app keeps the links valid.
COPY --from=build --chown=nonroot:nonroot /app /app
WORKDIR /app
USER nonroot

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
# Runs the PRE-BUILT bundle, not prototype/netserver.mjs: that one bundles on startup and
# therefore needs esbuild, which no longer ships in this image. The bundle reads $PORT the
# same way (platforms like Render/Fly inject their own).
CMD ["packages/server/dist/proto-server.mjs"]
