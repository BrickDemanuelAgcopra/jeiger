# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# `colyseus` — the authoritative RPS game server (PDD §9, §16).
#
# **Placeholder image.** `apps/game` is a scaffold until P59 · TASK-059 builds
# `RpsRoom`; what ships here is the process shell in `apps/game/src/main.ts`.
# The image itself is real — same base digest, same non-root runtime, same
# read-only layout as the API images — so P59 changes what runs, not how it is
# packaged.
#
# A separate file from `api.Dockerfile` rather than another target in it,
# because the two share nothing but the base image: different workspace filter,
# different dependency closure (Colyseus and its transport, none of the API's
# stores), different port, and a different lifecycle — the game server is the
# one deployable with sticky sessions and a PodDisruptionBudget of its own.
#
# Build from the repository root:
#   docker build -f infra/docker/colyseus.Dockerfile -t jeiger/colyseus .
# ---------------------------------------------------------------------------

ARG NODE_IMAGE=node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e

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
COPY apps/game apps/game

RUN pnpm --filter "@jeiger/game..." run build

RUN pnpm --filter "@jeiger/game" deploy --prod --legacy /deploy

# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS colyseus

# 2567 is the Colyseus default and what apps/game/.env.example uses.
ENV NODE_ENV=production \
    PORT=2567 \
    NODE_OPTIONS=--enable-source-maps \
    OTEL_SERVICE_NAME=jeiger-colyseus

WORKDIR /app

COPY --from=build --chown=root:root /deploy/package.json ./package.json
# Empty today — `apps/game` has no runtime dependency yet — but copied anyway so
# that adding Colyseus in P59 does not silently produce an image missing its
# node_modules.
COPY --from=build --chown=root:root /deploy/node_modules ./node_modules
COPY --from=build --chown=root:root /deploy/dist ./dist

USER node

EXPOSE 2567

# No probe yet: the placeholder listens on nothing, and a HEALTHCHECK that
# always passes reports health it never checked. P59 gives the room server an
# HTTP surface (Colyseus serves one alongside the WebSocket transport) and this
# becomes a real probe against it.
HEALTHCHECK NONE

CMD ["node", "dist/main.js"]
