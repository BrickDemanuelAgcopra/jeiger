- [x] TASK-006 · 2026-09-07 · CLAUDE.md (GitHub Actions, Docker, Security & infrastructure, Testing & quality gates) · PDD §16 · ADR-013 · 27 files, listed below · lint/typecheck/format clean · unit 340/340, coverage 94.59/83.20/95.19/96.66 · integration 26/26 under Testcontainers · `pnpm audit --audit-level=high` exit 0 · 5 of 8 images built; `docker run --read-only` api-core answers `/api/v1/health/live` 200 and reports all four stores `up` on `/ready`

  **What shipped**

  - **`.github/workflows/ci.yml`** — six jobs. `quality` (install → lint → typecheck → `test:cov` → `format:check` → `build`), `integration` (Testcontainers), `audit`, `image-matrix` + `images` (matrix build, nothing pushed), and a single `ci` gate job for branch protection. Top-level `permissions: {}`; every job grants itself `contents: read` and nothing else. Every action pinned by commit SHA with the version in a trailing comment, which is the form Dependabot rewrites: `actions/checkout` v7.0.1 `3d3c42e5`, `actions/setup-node` v7.0.0 `82076278`, `pnpm/action-setup` v6.1.0 `ea17c68d`, `actions/cache` v6.1.0 `55cc8345`, `docker/setup-buildx-action` v4.3.0 `37fe6310`, `docker/build-push-action` v7.3.0 `53b7df96` — each resolved from `gh api repos/<r>/releases/latest`, the annotated tag on `pnpm/action-setup` dereferenced to its commit. Turborepo remote cache via `TURBO_TOKEN` / `TURBO_TEAM` / `TURBO_API`; absent secrets degrade to the `actions/cache` `.turbo` entry rather than failing, so a fork PR still runs.
  - **`infra/docker/`** — `api.Dockerfile` (targets `api-core`, `api-worker`, `notification-worker`, `indexer`), `colyseus.Dockerfile`, `web.Dockerfile` (`ARG APP`), `images.json`, `docker-compose.apps.yml`, `README.md`. Base pinned to the `.nvmrc` version by **index** digest `node:24.20.0-bookworm-slim@sha256:ba849c60…` (from `docker buildx imagetools inspect`, so arm64 resolves too). `USER node`, application files `--chown=root:root`, `pnpm deploy --prod --legacy` for a devDependency-free tree, `HEALTHCHECK` or an explicit `HEALTHCHECK NONE` on every image.
  - **`.dockerignore`** — `.env*`, `*.key`/`*.pem`/`*.p8`/`*.p12`, `infra/local/certs/` and `.git/` are excluded from the build context, so "no secrets in layers" is structural rather than a promise about future COPY lines.
  - **`apps/api/src/{worker,notification,indexer}.ts` + `worker-entrypoint.ts`** — the three entrypoints the prompt names, as process shells: log the role, idle, exit 0 on SIGTERM. Replaced by P07+/P09/P21. Same for `apps/game/src/main.ts` (P59), which also needed `build`/`start` scripts and a `@jeiger/config` / `@types/node` / `typescript` devDependency set on `apps/game`.
  - **`apps/api/test/infra/dockerfiles.test.ts`** — the image invariants as a unit test needing no Docker, in the same place and for the same reason as `container-images.test.ts`: digest-pinned bases, `USER node` and never root, a `HEALTHCHECK` per file, a closed build-arg allow-list, `images.json` ↔ Dockerfile stage agreement against PDD §16's list of eight, every workspace manifest copied before the frozen install, and the `.dockerignore` security lines intact.
  - **`docs/adr/ADR-013-container-images-and-ci.md`**, **`docs/security/dependency-exceptions.md`**, `infra/docker/README.md`, index rows in `docs/adr/README.md` and `infra/README.md`.

  **Verification (executed)**

  ```
  pnpm lint          → Tasks: 10 successful, 10 total
  pnpm typecheck     → Tasks: 12 successful, 12 total
  pnpm test:cov      → 340 passed (340); All files 94.59 stmts / 83.20 branch / 95.19 funcs / 96.66 lines
  pnpm format:check  → All matched files use Prettier code style!
  pnpm build         → Tasks: 5 successful, 5 total
  pnpm audit --audit-level=high → 3 vulnerabilities found · 1 moderate | 2 high (2 ignored) · exit 0
  pnpm test:integration → Test Files 5 passed (5) · Tests 26 passed (26) · 42.11s
  ```

  Images — all five buildable targets, from the repository root:

  ```
  docker build -f infra/docker/api.Dockerfile --target api-core            → built
  docker build -f infra/docker/api.Dockerfile --target api-worker          → built
  docker build -f infra/docker/api.Dockerfile --target notification-worker → built
  docker build -f infra/docker/api.Dockerfile --target indexer             → built
  docker build -f infra/docker/colyseus.Dockerfile                         → built

  jeiger/api-core 563MB · jeiger/api-worker 563MB · jeiger/notification-worker 563MB
  jeiger/indexer 563MB · jeiger/colyseus 329MB
  ```

  Acceptance, run exactly as written:

  ```
  docker run -d --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
    --env-file <full apiEnvSchema env> -p 3001:3001 jeiger/api-core
  curl http://127.0.0.1:3001/api/v1/health/live → {"status":"ok"}  HTTP 200
  docker inspect --format '{{.State.Health.Status}}' → healthy
  ```

  And against the real data plane, which the acceptance did not require:

  ```
  pnpm infra:up (already up)
  docker compose -f infra/docker/docker-compose.apps.yml up -d api-core colyseus
  curl http://127.0.0.1:3001/api/v1/health/ready → "ok"
    postgres up · cassandra up · redis up · opensearch up
  ```

  Postgres there is reached over **verified** TLS, not merely encrypted: `infra/local`'s `pg_hba.conf` rejected the first, plaintext attempt outright ("no encryption"), and the fix was to mount the CA `pnpm infra:up` mints — whose SANs TASK-002 had already given `DNS:postgres` alongside `DNS:localhost`, so one certificate verifies from inside the compose network and from the host.

  The `colyseus` and `api-worker` images were also started `--read-only` and stopped with SIGTERM: both logged their start line, handled the signal and exited 0. The first version of both exited 13 ("Detected unsettled top-level await") because a signal handler is not a ref'd handle and does not hold Node's event loop open — to Kubernetes a CrashLoopBackOff. `test/worker-entrypoint.test.ts` locks the fix down so the "unused" keep-alive timer cannot be tidied away.

  **Two pre-existing defects this task had to fix to get green**

  - **`pnpm audit --audit-level=high` exited 1 on the repo as it stood** — three high advisories. `adm-zip` (GHSA-xcpc-8h2w-3j85) is reached through `cassandra-driver`, which pins `~0.5.10` and so cannot reach the patched `0.6.0`; resolved with a root `pnpm.overrides` entry. It is used only by the driver's DataStax Astra secure-connect-bundle path (unused — ADR-002 self-hosts Cassandra), and the four calls it makes were checked against `0.6.0` directly and then against a live node by the integration suite. The two `image-size` advisories (GHSA-w3rx-r6r6-pgpr, GHSA-5p2g-fcmc-qvqq) have **no published fix** — the advisories' own `Patched versions` is `<0.0.0` — and are reachable only through `@jeiger/ui-native → react-native → metro`, the bundler's dev server, which is in no deployable image. Recorded in `pnpm.auditConfig.ignoreGhsas` with the full reasoning in `docs/security/dependency-exceptions.md`; the `audit` job prints an unfiltered `pnpm audit` first so they stay visible in every run.
  - **`strict-peer-dependencies=true` made every resolving install fail.** Four unmet peers (`typeorm>ioredis`, `@nestjs/throttler>@nestjs/common` and `>@nestjs/core`, `jest-watch-typeahead>jest`) had been latent since TASK-005: `--frozen-lockfile` skips the check, so CI and `pnpm install` on an unchanged lockfile were fine, but `pnpm add` anything — and `pnpm deploy`, which every Dockerfile runs — died. Fixed with four named `pnpm.peerDependencyRules.allowedVersions` entries rather than switching the setting off, so a _new_ mismatch is still a hard failure. Each is a range upstream has not widened, not an incompatibility; reasoning and removal conditions in the same document.

  **Known and accepted**

  - **`web-consumer`, `web-business` and `web-admin` are written but not built.** `apps/web`, `apps/business` and `apps/admin` are TASK-001 scaffolds — one `src/index.ts` exporting a string, no Next.js, no `build` script — so `web.Dockerfile` cannot run against them and none of its assumptions has been executed. They carry `"buildable": false` with `unblockedBy` naming P28/P33/P31, which is what keeps them out of the CI matrix, and a test refuses an unbuildable entry that does not say why. A second test fails the moment one of those apps grows a `next.config.*`, so the handover cannot be forgotten. This is the one part of the acceptance ("`docker build` of each image succeeds locally") not met, and it is not meetable before those prompts run.
  - **Four API images, one Dockerfile.** The prompt asked for one file per image; they differ by a single `CMD`, so they are four build targets in `api.Dockerfile` instead — approved in planning, recorded in ADR-013. Each image name is still the literal `--target`.
  - **Testcontainers, not GitHub `services:`.** The prompt's phrasing predates P05, which built the harness with digest pins that `container-images.test.ts` ties to `infra/local`. A second list of pins in the workflow would drift, and the suite would end up testing versions nobody runs.
  - **The three worker images have `HEALTHCHECK NONE`.** They expose no port yet. A probe that always passes reports health it never checked; P09 and P21 give them a readiness surface and a real probe with it.
  - **Observed, not fixed:** the pino `exclude` for health routes in `apps/api/src/logging/logging.module.ts` does not match — its path is `'api/v1/health/{*rest}'` and every probe request is logged in full. Harmless until now, but the `HEALTHCHECK` added here polls every 15s, so it will produce steady log noise. It is P04's code and a one-line change; left for whoever next touches that module rather than folded into a CI task.
  - **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. The images run 24.20.0.

  **Files (27)**

  - Created (17): `.github/workflows/ci.yml`; `.dockerignore`; `infra/docker/{api.Dockerfile,colyseus.Dockerfile,web.Dockerfile,images.json,docker-compose.apps.yml,README.md}`; `apps/api/src/{worker-entrypoint,worker,notification,indexer}.ts`; `apps/api/test/worker-entrypoint.test.ts`; `apps/api/test/infra/dockerfiles.test.ts`; `apps/game/src/main.ts`; `docs/adr/ADR-013-container-images-and-ci.md`; `docs/security/dependency-exceptions.md`.
  - Modified (9): `package.json` (`pnpm.overrides`, `pnpm.peerDependencyRules`, `pnpm.auditConfig`, `audit` script); `pnpm-lock.yaml`; `apps/api/vitest.config.ts` (coverage excludes for the three entrypoints); `apps/game/package.json`; `apps/game/tsconfig.json`; `docs/adr/README.md`; `infra/README.md`; `Pending_Tasks.md`; `Completed_Tasks.md`.
  - Deleted (1): `infra/docker/.gitkeep`.
