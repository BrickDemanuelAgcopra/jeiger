# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# The four `apps/api` deployables (PDD §16): api-core, api-worker,
# notification-worker, indexer.
#
# One file, four targets. The images differ by exactly one thing — which
# `dist/*.js` the process runs — so four Dockerfiles would be four copies of the
# same install-build-prune sequence, kept in sync by hand. They are also built
# from one dependency graph: BuildKit computes `deps` and `build` once and all
# four leaf targets reuse them, which a split into four files cannot do.
# ADR-013 records the decision; `infra/docker/images.json` is the list of
# images, and `apps/api/test/infra/dockerfiles.test.ts` keeps the two in step.
#
# Build from the repository root:
#   docker build -f infra/docker/api.Dockerfile --target api-core -t jeiger/api-core .
#
# Invariants (CLAUDE.md, Docker):
#   · base image pinned by digest, never by a floating tag;
#   · runs as `node` (uid 1000), never root;
#   · application files owned by root, so the process cannot rewrite its own
#     code — which is also what lets the container run with `--read-only`;
#   · no secret in any layer: `.dockerignore` keeps `.env` and key material out
#     of the build context entirely, and nothing here takes a `--build-arg`
#     carrying a credential.
# ---------------------------------------------------------------------------

# node:24.20.0-bookworm-slim — the version in .nvmrc, resolved to the
# multi-architecture index digest so amd64 and arm64 builds agree.
ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

# ---------------------------------------------------------------------------
# base — Node plus the exact pnpm from `packageManager`, and nothing else.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base

# Corepack asks for confirmation before downloading a package manager; in a
# non-interactive build that is a hang, not a prompt. DO_NOT_TRACK because
# nothing in an image build is worth a telemetry round-trip.
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    DO_NOT_TRACK=1 \
    CI=true

WORKDIR /app

# `packageManager` in the root package.json is the single source of truth for
# the pnpm version; corepack reads it rather than this file repeating it.
COPY package.json ./
RUN corepack enable pnpm && corepack install

# ---------------------------------------------------------------------------
# deps — install the API's dependency closure against the committed lockfile.
#
# Only manifests are copied, so this layer survives every source change and
# re-runs only when a dependency actually moves.
#
# Every workspace manifest is copied, not just the three this image needs: pnpm
# verifies the lockfile against the projects `pnpm-workspace.yaml` matches, and
# a package whose directory is absent makes `--frozen-lockfile` fail with
# "lockfile is not up to date". `dockerfiles.test.ts` fails if a workspace
# package is added to the repo without a line here.
# ---------------------------------------------------------------------------
FROM base AS deps

COPY pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY apps/admin/package.json apps/admin/
COPY apps/api/package.json apps/api/
COPY apps/business/package.json apps/business/
COPY apps/game/package.json apps/game/
COPY apps/mobile/package.json apps/mobile/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
COPY packages/ui-native/package.json packages/ui-native/

# `@jeiger/api...` is the API plus its workspace dependencies — @jeiger/config
# and @jeiger/contracts — and nothing else: React Native, Expo, Storybook and
# Playwright never enter this image, not even as a build-time layer.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@jeiger/api..."

# ---------------------------------------------------------------------------
# build — compile, then produce a self-contained production tree.
# ---------------------------------------------------------------------------
FROM deps AS build

COPY tsconfig.base.json ./
COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY apps/api apps/api

# pnpm runs a filtered recursive script in topological order, so @jeiger/config
# and @jeiger/contracts emit their `dist` before `tsc` type-checks the API
# against them.
RUN pnpm --filter "@jeiger/api..." run build

# `pnpm deploy` resolves the workspace links into a real node_modules tree and
# drops devDependencies, which is what makes the runtime stage a plain COPY of
# one directory rather than a partial copy of a symlink farm. `--legacy`
# because this workspace links workspace packages rather than injecting them
# (.npmrc: node-linker=isolated).
RUN pnpm --filter "@jeiger/api" deploy --prod --legacy /deploy

# TypeScript 7 arrives as an optional peer resolved into production
# dependencies (`pnpm why typescript --prod`) and brings its native compiler, a
# Go binary Trivy finds Go stdlib CVEs in. `require('typescript')` loads
# `lib/version.cjs` and nothing at runtime spawns `tsc`, so the platform
# packages go (TASK-109a).
RUN rm -rf /deploy/node_modules/.pnpm/@typescript+typescript-*

# ---------------------------------------------------------------------------
# runtime — what actually ships. Nothing from `build` but /deploy.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

ENV NODE_ENV=production \
    PORT=3001 \
    NODE_OPTIONS=--enable-source-maps

# TASK-109a: what the base image ships that this process never runs, gone;
# what Debian has fixed since the base was built, taken. Trivy (`ci.yml`,
# image-scan) fails a build on a fixable HIGH or CRITICAL, and every one it
# found in the 24.20.0 images was here: perl-base and pcre2 behind their
# security updates, and npm's own bundled dependencies (brace-expansion,
# undici, tar, ip-address). The process is `node`; npm, npx, corepack and
# yarn are package managers for a build that already happened.
# The day this layer was last refreshed (`ci.yml`/`deploy.yml` pass today's
# UTC date). Without it the cached `apt-get upgrade` layer kept apt 2.6.1
# after Debian shipped 2.6.2 for CVE-2026-109518, and the image scan failed
# (full run 45028008687). Busts this layer once a day, nothing else.
ARG APT_REFRESH=unset
RUN echo "apt refresh ${APT_REFRESH}" \
    && apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*

WORKDIR /app

# Owned by root and run as `node`: the process cannot modify the code it is
# executing. This is also why `--read-only` works — the image needs no writable
# path of its own, and /tmp is supplied as a tmpfs by whoever runs it.
#
# Explicit paths rather than the whole of /deploy: `pnpm deploy` copies
# the package directory as-is, and `apps/api` has no `files` field, so a plain
# copy would ship `src/`, `test/`, `vitest.config.ts` and a 1 MB
# `tsconfig.tsbuildinfo` into production. Naming what the image needs keeps that
# true regardless of what later lands in the package directory.
COPY --from=build --chown=root:root /deploy/package.json ./package.json
COPY --from=build --chown=root:root /deploy/node_modules ./node_modules
COPY --from=build --chown=root:root /deploy/dist ./dist
# P78: Apple's public root certificates, which `AppleSignedData` verifies App
# Store signatures against (`dist/…/store` resolves `../../../../assets`).
COPY --from=build --chown=root:root /deploy/assets ./assets

# uid 1000, shipped by the base image (CLAUDE.md, Docker: `USER node`).
USER node

# ---------------------------------------------------------------------------
# api-core — the HTTP surface.
# ---------------------------------------------------------------------------
FROM runtime AS api-core

ENV OTEL_SERVICE_NAME=jeiger-api-core

EXPOSE 3001

# `/health/live` sits under the `/api` global prefix and URI version v1
# (src/bootstrap.ts), and deliberately checks nothing external: a liveness probe
# that touches the database turns a store outage into a rolling restart.
# Readiness is `/api/v1/health/ready` and belongs to Kubernetes, not to Docker —
# Docker has no notion of removing a container from a Service.
#
# `node -e` rather than curl, because the slim base ships no HTTP client and
# adding one would put a CVE surface in the image for the sake of a probe.
# --start-period is 90s because InfraModule attempts four store connections at
# boot and each unreachable one costs its own timeout; the listener is up well
# before that when the data plane is healthy. Probe failures inside the start
# period do not count towards --retries, so a generous window costs nothing and
# a short one reports a booting container as unhealthy.
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/v1/health/live').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# OpenTelemetry is preloaded with --import so its instrumentation patches `http`
# and `express` before the app imports them (see src/telemetry/otel.ts). This
# mirrors the package `start` script minus its --env-file development
# affordance: a container's configuration comes from the environment.
CMD ["node", "--import", "./dist/telemetry/otel.js", "dist/main.js"]

# ---------------------------------------------------------------------------
# api-worker — BullMQ processors for the domain modules' background work.
# ---------------------------------------------------------------------------
FROM runtime AS api-worker

ENV OTEL_SERVICE_NAME=jeiger-api-worker

# ffmpeg — and *only* in this image (P17, `MED-1`).
#
# The `media` queue transcodes uploaded video to MP4 and extracts a poster
# frame, which PDD §16 and the P17 prompt put in `api-worker`. `api-core`
# accepts a video and enqueues it, and never spawns anything, so shipping the
# codecs there would be tens of megabytes of CVE surface for a binary that is
# never executed.
#
# From Debian's own archive rather than an npm package that downloads a binary
# at install time: `ffmpeg-static` and friends fetch an unpinned executable
# outside the lockfile's review, which is the opposite of "no secrets in
# layers, pinned digests" (CLAUDE.md, Docker). `apt` runs as root and the image
# returns to `node` immediately afterwards; the lists are removed in the same
# layer so they are not in the image at all.
USER root
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked     --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked     apt-get update     && apt-get install --no-install-recommends -y ffmpeg     && rm -rf /var/lib/apt/lists/*
USER node

# No HTTP surface yet, so there is nothing truthful to probe: a HEALTHCHECK that
# always passes is worse than none, because it reports health it never checked.
# The prompts that give these roles work (P07 onward, P09, P21) give them a
# readiness surface too, and this becomes a real probe then.
HEALTHCHECK NONE

CMD ["node", "--import", "./dist/telemetry/otel.js", "dist/worker.js"]

# ---------------------------------------------------------------------------
# notification-worker — the PDD §12 delivery pipeline (P09 · TASK-009).
# ---------------------------------------------------------------------------
FROM runtime AS notification-worker

ENV OTEL_SERVICE_NAME=jeiger-notification-worker

HEALTHCHECK NONE

CMD ["node", "--import", "./dist/telemetry/otel.js", "dist/notification.js"]

# ---------------------------------------------------------------------------
# indexer — CDC into OpenSearch (PDD §11, P21 · TASK-021).
# ---------------------------------------------------------------------------
FROM runtime AS indexer

ENV OTEL_SERVICE_NAME=jeiger-indexer

HEALTHCHECK NONE

CMD ["node", "--import", "./dist/telemetry/otel.js", "dist/indexer.js"]
