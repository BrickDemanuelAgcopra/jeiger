# JEIGER — Completed Tasks

Append-only log, newest last. An entry is added only after the task's acceptance criteria have been executed and the output checked — never on intent (CLAUDE.md, Workflow).

Line format (CLAUDE.md, Task files):

```
- [x] TASK-### · date · PRD IDs · files · verification
```

Longer evidence (command output, migration logs, test summaries) goes in an indented block under its line.

---

- [x] TASK-001 · 2026-09-06 · CLAUDE.md (Monorepo, Task files) · PDD §16 deployables · feature map §0 · PRD §12 (gains §12.1) · 71 files, listed below · lint/typecheck/test/format gates green, 110 task lines seeded, ADR-001..009 committed

  **Prompt:** P01 · **Commits:** `cc669a8` chore(repo): bootstrap monorepo, `ca21d56` chore(repo): trim tsconfig to the specified strictness set.

  **Files touched**
  - Root config: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.npmrc`, `.nvmrc`, `.editorconfig`, `.gitignore`, `.gitattributes`, `.oxlintrc.json`, `.prettierrc.json`, `.prettierignore`
  - Task files: `Pending_Tasks.md` (110 lines), `Completed_Tasks.md`
  - Docs: `docs/JEIGER_PRD.md`, `docs/JEIGER_PDD.md`, `docs/jeiger-feature-map.md` moved from root; `docs/IMPLEMENTATION_PLAN.md` added; `docs/adr/ADR-001..009.md` + `docs/adr/README.md`
  - Workspaces: `apps/{api,game,web,business,admin,mobile}` and `packages/{contracts,ui,config}` — `package.json`, `tsconfig.json`, `src/index.ts`, `README.md` each
  - Infra: `infra/README.md`, `.gitkeep` in `infra/{local,docker,k8s}`
  - CI: `.github/dependabot.yml` (weekly npm across root + every workspace, weekly github-actions)
  - `CLAUDE.md` — content unchanged; Prettier normalised blank lines around headings and fences so it passes `format:check`

  **Toolchain** (`pnpm add pkg@latest`, exact pins, all latest stable on 2026-09-06): turbo 2.10.12 · typescript 7.0.2 · oxlint 1.81.0 · prettier 3.9.6. Node pinned to 24.20.0 (current Active LTS) in `.nvmrc` and `engines`; pnpm 10.30.3 in `packageManager`.

  **APIs verified before use, not recalled:** turbo's task key is `tasks` (confirmed against `node_modules/turbo/schema.json`, whose `Pipeline` definition supplied `cache`/`persistent`/`dependsOn`/`outputs`); oxlint's `--deny-warnings` / `--no-error-on-unmatched-pattern` flags and `.oxlintrc.json` shape confirmed against `oxlint --help`, `node_modules/oxlint/configuration_schema.json` and `oxlint --print-config`; Node LTS channel confirmed against `nodejs.org/dist/index.json`.

  **Verification**

  ```
  $ pnpm install
    WARN Unsupported engine: wanted {"node":">=24.20.0"} (current v22.20.0)
    Scope: all 10 workspace projects — Done in 216ms
  $ pnpm outdated
    (no output — every pin is current)
  $ pnpm turbo run lint        → Tasks: 9 successful, 9 total   [ACCEPTANCE]
  $ pnpm turbo run typecheck   → Tasks: 9 successful, 9 total
  $ pnpm turbo run test        → Tasks: 9 successful, 9 total   (placeholders; real tests from P03)
  $ pnpm format:check          → All matched files use Prettier code style!
  $ grep -c '^- \[' Pending_Tasks.md → 110
  $ ls docs/adr/ADR-*.md | wc -l      → 9
  $ git status --porcelain | wc -l    → 0
  ```

  **Decisions recorded, not invented**
  - ADR-001..008 are transcribed from `docs/IMPLEMENTATION_PLAN.md` §0.3 with their stated reasons.
  - ADR-009's six defaults are appended to the PRD as **§12.1**, each mapped to its PDD §21 config key, so the six PRD §12 open questions are unblocked without being closed.
  - `docs/` is the single home for the three specs (no root duplicates) — CLAUDE.md already cites `docs/…` paths.
  - Node pinned to 24.20.0 although this machine runs v22.20.0: `pnpm install` warns but succeeds. **Upgrade local Node to 24.20.0 before TASK-002.**

  **Left for later prompts, deliberately:** no Dockerfiles or CI workflow (P06), no local infra compose (P02), no real presets in `packages/config` (P02), no app code — the nine workspaces are placeholders whose only job is to install, lint and typecheck.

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

- [x] TASK-003 · 2026-09-06 · PLAN-2, CFG-1, FLAG-1 · PDD §6, §7.3, §8.3, §11, §21 · Feature map §29, §38 · 30 files, listed below · both packages build to `dist` with declarations; 63 + 21 tests; FeatureKey duplicate check passes; lint/typecheck/test/format green across all 9 workspaces

  **Prompt:** P03 · `packages/contracts` and `packages/ui` scaffolds.

  **Files touched**
  - Contracts source: `packages/contracts/src/{primitives,errors,pagination,feature-keys,entitlement,domain-events,config-keys,standard-schema,index}.ts`
  - Contracts tests: `packages/contracts/test/{feature-keys,entitlement,errors,pagination,domain-events,config-keys,standard-schema}.test.ts`
  - Contracts config: `packages/contracts/{package.json,tsconfig.json,tsconfig.test.json,vitest.config.ts,README.md}`
  - UI source: `packages/ui/src/lib/cn.ts`, `src/styles/tokens.css`, `src/components/{button,card,dialog,sheet,form,toast,data-table,skeleton,tabs}.tsx`, `src/index.ts`
  - UI tests: `packages/ui/test/{setup.ts,cn.test.ts,button.test.tsx,form.test.tsx,data-table.test.tsx}`
  - UI config: `packages/ui/{package.json,tsconfig.json,tsconfig.test.json,vitest.config.ts,README.md}`
  - Presets: `packages/config/oxlint/a11y.json` (new), `oxlint/react.json`, `tsconfig/react.json`, `tsconfig/next.json`, `README.md`
  - Docs / repo: `docs/JEIGER_PRD.md` (§12 question 7 + §12.1 row 7), `turbo.json` (stale `test` description)

  **Packages added** — latest stable on 2026-09-06, verified against the registry, all pinned exact:
  contracts — `zod 4.5.4`, `@standard-schema/spec 1.1.0`, `vitest 5.0.0`, `@types/node 26.4.1`, `typescript 7.0.2`.
  ui — `@radix-ui/react-{slot 1.3.3, dialog 1.1.23, tabs 1.1.21, label 2.1.15}`, `@tanstack/react-table 9.2.4`,
  `class-variance-authority 0.7.1`, `clsx 2.1.1`, `tailwind-merge 3.6.0`, `lucide-react 1.41.0`,
  `react-hook-form 7.87.0`, `@hookform/resolvers 5.9.1`, `sonner 2.0.8`; dev `react`/`react-dom 19.2.8`,
  `@types/react 19.2.18`, `@types/react-dom 19.2.7`, `@vitejs/plugin-react 6.1.1`, `jsdom 30.0.1`,
  `@testing-library/{react 16.3.3, dom 10.4.1, jest-dom 7.0.1, user-event 14.6.7}`.
  `pnpm outdated -r` was clean at session start; nothing needed upgrading.

  **APIs verified against installed types, not recalled**
  - zod 4.5.4: `.strict()`/`z.strictObject`, `z.discriminatedUnion`, `z.iso.datetime({offset:true})`, `z.base64url()`,
    `z.int()`, `z.ZodSafeParseResult`, and `z.core.toDotPath` — whose implementation (`v4/core/errors.js:240`) emits
    `participants[1].share_pct`, which the errors test asserts.
  - **`z.record(enum, value)` in zod 4 is exhaustive** — it demanded a decision for all 53 keys. `GET /me/can`
    answers only the keys asked for, so `CanResponseSchema` uses `z.partialRecord`. Caught by a failing test.
  - `@standard-schema/spec 1.1.0`: `Issue.path` is `ReadonlyArray<PropertyKey | PathSegment>`, exactly what
    `toDotPath` accepts; zod implements `~standard` (`zod/v4/core/schemas.d.cts:110`), asserted in a test.
  - **`@tanstack/react-table` v9 is not v8.** There is no `getCoreRowModel()` and no `useReactTable`: features are
    registered statically with `tableFeatures({...})` and the table is built with `useTable(options, selector?)`.
    `getVisibleCells` belongs to `columnVisibilityFeature`, not the core row, so `DataTable` reads it only when
    present and falls back to `getAllCells`. Every shadcn DataTable snippet in circulation targets v8.
  - oxlint 1.81.0 ships 36 `jsx-a11y` rules; the names in `a11y.json` were extracted from the installed
    `configuration_schema.json` rather than assumed.
  - `@testing-library/user-event` has no usable default export under `verbatimModuleSyntax`; the named
    `userEvent` export is used instead.
  - TypeScript 7.0.2 resolves `extends` through a workspace package's `exports` map, so both packages extend
    `@jeiger/config/tsconfig/*` by specifier — the first consumers of the TASK-002 presets.

  **Verification**

  ```
  $ pnpm outdated -r                     → nothing outdated
  $ pnpm run build                       → 2 successful, 2 total; dist/index.d.ts emitted for both   [ACCEPTANCE]
  $ pnpm run lint                        → 9 successful, 9 total (0 warnings, 0 errors; 226 rules on ui)
  $ pnpm run typecheck                   → 9 successful, 9 total
  $ pnpm run test                        → 9 successful, 9 total
      @jeiger/contracts  7 files, 63 tests passed                                                    [ACCEPTANCE]
      @jeiger/ui         4 files, 21 tests passed                                                    [ACCEPTANCE]
      @jeiger/config     2 files, 34 tests passed (unchanged)
  $ pnpm format:check                    → All matched files use Prettier code style!
  ```

  The FeatureKey acceptance criterion is `packages/contracts/test/feature-keys.test.ts`: it asserts
  `new Set(FEATURE_KEYS).size === FEATURE_KEYS.length`, names any duplicate it finds, fixes the count at 53,
  checks the eight keys PDD §6 spells out verbatim are present, and asserts `FEATURE_KEY_META` covers exactly
  the enum — so a key added to one and not the other fails to compile _and_ fails the test.

  **Decisions recorded, not invented**
  - **PRD §12 gains question 7.** Feature map §38 lists three dating rules by description only (daily like quota,
    Discover refresh time, snooze durations) and gives no number for `match.extend_limit` or `dating.weights`.
    The three unnamed rules are not catalogued at all; the two named ones are catalogued with `default: undefined`
    and surface in `CONFIG_KEYS_WITHOUT_DEFAULT`, so the config module will require an administrator value.
    Naming a key or picking a like quota here would have shipped an answer to an open product question.
  - **`FEATURE_KEY_META` classifies each key as `boolean | limit | quota`** because feature map §29 states the
    matrix in exactly those three forms (`groups_max` is a ceiling, `SuperSwipes/wk` is a consumed allowance).
    Collapsing them to booleans would leave the plan builder unable to express "5 groups".
  - **`masonry_featured_ratio` is stored as the integer denominator N of "1 in N"** (default 6, PDD §21 "1/6"),
    documented on the key, so the value stays an integer rather than a float that drifts.
  - **Notification triggers are excluded from `DOMAIN_EVENT_NAMES`.** PDD §12's `event.invitation`,
    `rps.countdown` etc. are the notification engine's vocabulary derived from these events; merging the two
    would make every module a publisher of notification concerns. The 15 names here each cite a PDD section.
  - **`DataTable` takes a built table, not `columns`+`data`.** v9's static feature registration is a per-screen
    choice; taking the instance keeps the caller's inference and lets one component serve every feature set.
  - **`types: ["node"]` moved from the `react` tsconfig preset to `next`.** A browser component library must not
    have Node globals in scope — that is how `process.env` reaches a client bundle; a Next app runs server code
    and does need them. `packages/ui` was the first consumer of the preset, so nothing else was affected.
  - **Three lint rules turned off, each for a false positive, not for convenience:** `react/react-in-jsx-scope`
    (the repo uses the automatic JSX runtime) and `import/no-unassigned-import` (CSS and polyfill imports are
    normal in React) in the `react` preset; `jsx-a11y/control-has-associated-label` in `a11y.json`, which flags a
    plain `<td>` whose content is a component — every TanStack cell would otherwise need a suppression. The other
    35 `jsx-a11y` rules are on at `error`.
  - **The `turbo.json` `test` task declares no `outputs`.** `coverage/**` was tried and warned on all nine
    workspaces because nothing emits coverage yet; it lands with the `apps/api` 80% floor.

  **Left for later prompts, deliberately:** no `entitlement` client SDK (it will be built against
  `CanQuerySchema`); no per-module request/response DTOs — only the cross-cutting shapes; no Storybook;
  `packages/ui` has no consumer yet, so the Tailwind import chain is documented but not exercised by an app build.

  **Still open from TASK-001:** local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
  succeeds. Nothing in this task depends on it.
