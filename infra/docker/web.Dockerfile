# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# The three Next.js deployables (PDD §16): web-consumer (`apps/web`),
# web-business (`apps/business`), web-admin (`apps/admin`).
#
# **Not yet buildable.** All three apps are still TASK-001 scaffolds — a single
# `src/index.ts` exporting a string, no Next.js, no `build` script — so this
# file describes an image that cannot be produced today. It is written now
# because P06 owns the packaging decisions (base digest, non-root user,
# read-only layout, standalone output) and those should not be re-invented three
# times later. `infra/docker/images.json` marks the three entries
# `"buildable": false`, which is what keeps them out of the CI matrix; the
# prompts that create the apps — P28 (web-consumer), P31 (web-admin),
# P33 (web-business) — flip one boolean each and CI starts building them.
#
# One file for the three, parameterised by `APP`, for the same reason
# `api.Dockerfile` has four targets: the images differ by which workspace is
# built and which port it serves, and nothing else.
#
#   docker build -f infra/docker/web.Dockerfile \
#     --build-arg APP=web --build-arg PORT=3000 -t jeiger/web-consumer .
#
# **What the apps must provide** for this to work (P28/P31/P33):
#   · `output: 'standalone'` in `next.config.ts` — the whole packaging strategy
#     below depends on it. Without it `.next/standalone` does not exist and the
#     `COPY` fails loudly rather than shipping a broken image;
#   · a `build` script running `next build`;
#   · `proxy.ts` rather than `middleware.ts` for auth redirects (CLAUDE.md).
#
# Build-arg hygiene: `NEXT_PUBLIC_*` values are inlined into the client bundle
# at build time, so they are baked into the image and are **public by
# definition**. Nothing else may be passed as a build arg — a server-side secret
# given to `docker build` ends up in the image history. Server configuration
# (`API_INTERNAL_URL`, `CSRF_SECRET`) is read from the environment at runtime,
# which is why `webEnvSchema` in @jeiger/config separates the two.
# ---------------------------------------------------------------------------

ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

# Which workspace under apps/ to build: web | business | admin.
ARG APP=web
# 3000 consumer, 3002 business, 3003 admin — the ports apps/api/.env.example
# already lists in CORS_ALLOWED_ORIGINS.
ARG PORT=3000

# ---------------------------------------------------------------------------
# base
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    DO_NOT_TRACK=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    CI=true

WORKDIR /app

COPY package.json ./
RUN corepack enable pnpm && corepack install

# ---------------------------------------------------------------------------
# deps
# ---------------------------------------------------------------------------
FROM base AS deps

ARG APP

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
    pnpm install --frozen-lockfile --filter "@jeiger/${APP}..."

# ---------------------------------------------------------------------------
# build — `next build` with standalone output.
# ---------------------------------------------------------------------------
FROM deps AS build

ARG APP

COPY tsconfig.base.json ./
COPY packages/config packages/config
COPY packages/contracts packages/contracts
COPY packages/ui packages/ui
COPY apps/${APP} apps/${APP}

# Public configuration only — see the header. Each is inlined into the client
# bundle, so an image built for one environment cannot be promoted to another;
# that is a property of Next.js, not a choice made here.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_COLYSEUS_URL
ARG NEXT_PUBLIC_CDN_URL
ARG NEXT_PUBLIC_MAPS_PUBLIC_KEY
# TASK-191: web-consumer and web-business only; web-build-args.sh omits it
# elsewhere and when unset, and an empty value is "payments not available".
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_PUBLIC_COLYSEUS_URL=${NEXT_PUBLIC_COLYSEUS_URL} \
    NEXT_PUBLIC_CDN_URL=${NEXT_PUBLIC_CDN_URL} \
    NEXT_PUBLIC_MAPS_PUBLIC_KEY=${NEXT_PUBLIC_MAPS_PUBLIC_KEY} \
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY}

RUN pnpm --filter "@jeiger/${APP}..." run build

# ---------------------------------------------------------------------------
# runtime — the standalone server and nothing else.
#
# `next build` with `output: 'standalone'` emits a self-contained server plus
# exactly the node_modules it traced as reachable, which is why this stage does
# no install of its own. `static` and `public` are copied separately: the
# standalone tracer deliberately omits them, because in a CDN-fronted deployment
# they are served from the CDN rather than by the Node process.
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

ARG APP
ARG PORT
# TASK-191: the server half reads the publishable key at request time
# (`stripePublishableKey()`, `proxy.ts`'s CSP), and the chart's ConfigMap
# carries only the four hostname-derived NEXT_PUBLIC_* values. So the build
# argument is frozen into the runtime environment too; unset, it is empty, and
# empty is "payments not available".
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY}

# HOSTNAME is set because the standalone server binds localhost by default,
# which in a container means nothing outside it can connect. SERVER_ENTRY exists
# because CMD does not expand build args — only ENV, WORKDIR and COPY do — so
# the per-app path has to be frozen into the environment here.
ENV NODE_ENV=production \
    PORT=${PORT} \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--enable-source-maps \
    SERVER_ENTRY=/app/apps/${APP}/server.js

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

COPY --from=build --chown=root:root /app/apps/${APP}/.next/standalone ./
COPY --from=build --chown=root:root /app/apps/${APP}/.next/static ./apps/${APP}/.next/static
# `public/` must exist in the app, even if only as a favicon: a COPY of a
# missing path fails the build. Every Next.js app has one by convention, and
# failing here is the right outcome if one does not.
COPY --from=build --chown=root:root /app/apps/${APP}/public ./apps/${APP}/public

USER node

EXPOSE ${PORT}

# Next.js has no built-in health route, so P28 adds `/api/health` as a Route
# Handler. `node -e` rather than curl: the slim base ships no HTTP client.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# The standalone output keeps the workspace layout, so the server entry sits at
# the app's path inside it rather than at the root. `exec` so that node replaces
# the shell as PID 1 and receives the kubelet's SIGTERM directly.
CMD ["sh", "-c", "exec node \"$SERVER_ENTRY\""]
