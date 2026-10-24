- [x] TASK-002 · 2026-09-06 · PDD §2, §5.1, §16 · CLAUDE.md (Security & infrastructure, Dependencies) · ADR-008 · 33 files, listed below · `pnpm infra:reset` brings 8/8 containers healthy from empty volumes and all 27 infrastructure checks pass; 34 unit tests; lint/typecheck/test/format green

  **Prompt:** P02 · Local infrastructure & environment schema.

  **Files touched**
  - Local data plane: `infra/local/docker-compose.yml`, `.env.example`, `scripts/infra.mjs`, `postgres/{entrypoint.sh,pg_hba.conf}`, `cassandra/{entrypoint.sh,init.sh}`, `redis/redis.conf`, `minio/init.sh`, `otel/collector.yaml`, `init/postgres/{00-run.sh,01-extensions.sql,02-roles.sql,03-grants.sql}`, `init/cassandra/01-roles-keyspaces.cql`
  - Presets: `packages/config/tsconfig/{base,node,nest,react,next}.json`, `oxlint/{base,node,react}.json`, `prettier/index.js`, `tailwind/preset.css`, `eslint/typed-rules.js`
  - Env contract: `packages/config/src/{env.schema.ts,env.ts,index.ts}`, `test/{env.schema.test.ts,tailwind.preset.test.ts}`, `vitest.config.ts`, `package.json`, `tsconfig.json`, `README.md`
  - Examples: `.env.example` in `apps/{api,game,web,business,admin,mobile}`
  - Docs: `docs/LOCAL_SETUP.md`, `infra/README.md`
  - Root: `package.json` (`infra:up|down|reset|logs|verify`, `lint` now also covers `infra/`), `tsconfig.base.json` (re-export), `.oxlintrc.json` (extends the preset), `prettier.config.js` replacing `.prettierrc.json`, `.gitignore`, and the nine workspace `lint` scripts now pointing at a shared oxlint preset

  **Images** — every one pinned by tag **and digest**, latest stable on 2026-09-06 verified against the Docker Hub API: `postgis/postgis:16-3.5` (newest PostGIS for PG16; 3.6 has no PG16 build) · `cassandra:5.0.9` (6.0 is alpha) · `redis:8.10.1` · `opensearchproject/opensearch:3.8.0` · `minio/minio:RELEASE.2025-09-07T16-13-09Z` + `minio/mc:RELEASE.2025-08-13T08-35-41Z` (MinIO has published no newer community image) · `axllent/mailpit:v1.31.1` · `otel/opentelemetry-collector-contrib:0.160.0` · `jaegertracing/jaeger:2.20.0`. Packages: zod 4.5.4, vitest 5.0.0, tailwindcss + @tailwindcss/cli 4.3.3, @types/node 26.4.1 (exact pins).

  **APIs verified before use, not recalled**
  - The cassandra:5.0.9 entrypoint maps only `broadcast_address, broadcast_rpc_address, cluster_name, endpoint_snitch, listen_address, num_tokens, rpc_address, start_rpc` into `cassandra.yaml` — read from `/usr/local/bin/docker-entrypoint.sh` in the image. `authenticator` is **not** among them, hence the wrapper entrypoint.
  - `cassandra.yaml` in 5.0.9 uses the flat `authenticator: AllowAllAuthenticator` form (line 198), not the nested `class_name` form.
  - zod 4 surface confirmed against installed `.d.ts`: `z.url()`, `z.stringbool()`, `z.coerce`, `z.prettifyError`, `z.treeifyError`, `ZodObject.shape`.
  - oxlint `extends` takes `string[]` of paths relative to the config file (`node_modules/oxlint/configuration_schema.json`); the resolved chain was checked with `oxlint --print-config`.
  - Tailwind 4.3.3 tree-shakes an unused `@theme` variable and emits `@theme static` unconditionally — established by compiling both forms with the installed CLI before writing the preset.
  - Jaeger v2's health endpoint is the collector `health_check` extension on `:13133`; the image ships busybox, not curl — both checked in the running container.

  **Verification**

  ```
  $ pnpm infra:reset                     # empty volumes, regenerated certificates
    Container jeiger-local-{postgres,cassandra,redis,opensearch,minio,mailpit,otel-collector,jaeger}  Healthy
    jeiger-init: cassandra ready — keyspaces jeiger_core, jeiger_social, jeiger_game, jeiger_analytics
    jeiger-init: minio ready — buckets media-private, media-public; app user jeiger_app
    27/27 infrastructure checks ok — "All infrastructure checks passed."   [ACCEPTANCE]
  $ docker compose ps                    → 8 services, all "(healthy)"     [ACCEPTANCE]
  $ pnpm run lint                        → 9 successful, 9 total (+ infra/ clean)
  $ pnpm turbo run typecheck             → 9 successful, 9 total
  $ pnpm turbo run test                  → 34 tests passed (2 files)       [ACCEPTANCE]
  $ pnpm format:check                    → All matched files use Prettier code style!
  $ git check-ignore infra/local/.env infra/local/certs/server.key → both ignored
  ```

  The 27 checks in `pnpm infra:verify` cover the acceptance criteria directly: each of `jeiger_api`/`jeiger_worker`/`jeiger_indexer`/`jeiger_game` connects over TLS to PostgreSQL and is asserted **not** to be a superuser; a plaintext TCP connection is asserted to be _rejected_; each of the four Cassandra roles authenticates while an unauthenticated connection and the default `cassandra`/`cassandra` password both fail; `redis-cli` succeeds with the password and gets `NOAUTH` without it; OpenSearch answers over TLS with credentials and refuses anonymously; the scoped MinIO account reaches both buckets while an anonymous listing is refused.

  **Decisions recorded, not invented**
  - **Redis 8.10.1, not the "Redis 7" the prompt named.** CLAUDE.md's absolute prohibitions include "install anything but the latest stable", and 7.4.x is a superseded line. `requirepass` and `protected-mode` are unchanged in 8.x, and Redis 8 restored an AGPL option. Flagged rather than silently substituted.
  - **Jaeger, not Tempo,** for the `Jaeger/Tempo` choice in the prompt: a single binary with no storage configuration. Apps export to the collector, never to the backend, so swapping it is one exporter block.
  - **`jeiger_api` owns schema `public`** and is therefore the identity migrations run as. The prompt named exactly four roles, so no fifth `jeiger_migrator` was invented; `ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api` keeps worker/indexer/game grants correct for tables that do not exist yet.
  - **Container names are prefixed `jeiger-local-`.** Stale containers from an abandoned prototype at `C:\Users\bma58\OneDrive\Desktop\Project\jeiger\docker` already hold the bare `jeiger-*` names on this machine; namespacing avoids touching anything outside this repository.
  - **Third-party values in `.env.example` are non-functional placeholders** rather than optional keys, so the schema stays strict in production. A test asserts each example both satisfies its schema and declares nothing the schema does not know.
  - Brand colour and radius are runtime `--jeiger-*` custom properties in the Tailwind preset because the feature map lists them under Central settings, not as build-time constants.

  **Left for later prompts, deliberately:** no Cassandra tables and no OpenSearch index templates or per-index roles (P05); no Dockerfiles or CI service containers (P06); `packages/contracts` and `packages/ui` untouched (P03); the presets are wired but no app consumes the Tailwind or Nest tsconfig preset yet.

  **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Nothing in this task depends on it.
