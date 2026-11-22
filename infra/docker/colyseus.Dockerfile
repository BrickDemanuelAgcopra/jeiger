# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# `colyseus` — the RPS game server (PDD §9, §16; P59 · TASK-059, ADR-067).
#
# `RpsRoom`, a view over the game `api-core` owns: it reaches Redis (Colyseus
# presence and matchmaking) and the API's internal routes, and nothing else.
# Same base digest, same non-root runtime and read-only layout as the API images.
#
# A separate file from `api.Dockerfile` rather than another target in it,
# because the two share nothing but the base image: different workspace filter,
# different dependency closure (Colyseus and its transport, none of the API's
# stores), different port, and a different lifecycle — the game server is the
# one deployable whose ingress routes by game and a PodDisruptionBudget of its own.
#
# Build from the repository root:
#   docker build -f infra/docker/colyseus.Dockerfile -t jeiger/colyseus .
# ---------------------------------------------------------------------------

ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

# ---------------------------------------------------------------------------
# base — Node plus the exact pnpm from `packageManager`.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    DO_NOT_TRACK=1 \
    CI=true

WORKDIR /app

COPY package.json ./
RUN corepack enable pnpm && corepack install

# ---------------------------------------------------------------------------
# deps — every workspace manifest (pnpm checks the lockfile against the whole
# workspace), then an install filtered to this app's closure alone.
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

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@jeiger/game..."

# ---------------------------------------------------------------------------
# build — compile to dist, then prune to a production tree.
# ---------------------------------------------------------------------------
FROM deps AS build

COPY tsconfig.base.json ./
COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY apps/game apps/game

RUN pnpm --filter "@jeiger/game..." run build

RUN pnpm --filter "@jeiger/game" deploy --prod --legacy /deploy

# TypeScript 7 arrives as an optional peer resolved into production
# dependencies (`pnpm why typescript --prod`) and brings its native compiler, a
# Go binary Trivy finds Go stdlib CVEs in. `require('typescript')` loads
# `lib/version.cjs` and nothing at runtime spawns `tsc`, so the platform
# packages go (TASK-109a).
RUN rm -rf /deploy/node_modules/.pnpm/@typescript+typescript-*

# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS colyseus

# 2567 is the Colyseus default and what apps/game/.env.example uses.
ENV NODE_ENV=production \
    PORT=2567 \
    NODE_OPTIONS=--enable-source-maps \
    OTEL_SERVICE_NAME=jeiger-colyseus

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

COPY --from=build --chown=root:root /deploy/package.json ./package.json
COPY --from=build --chown=root:root /deploy/node_modules ./node_modules
COPY --from=build --chown=root:root /deploy/dist ./dist

USER node

EXPOSE 2567

# Liveness only, and it checks nothing external — api-core's rule: a liveness
# probe that touched Redis or the API would turn their outage into a restart
# loop that also drops every open room. Readiness (`/health/ready`: the API
# accepted a heartbeat recently and Redis answers) is Kubernetes' business.
# `node -e` because the slim base ships no HTTP client.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health/live').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/main.js"]
