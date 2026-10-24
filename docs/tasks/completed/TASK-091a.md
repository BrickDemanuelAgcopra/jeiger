- [x] TASK-091a · 2026-09-26 · PRD INT-1, MON-3, MON-1 · Feature map §36 row 2, §39 ("Places-style API
      monetization"), §7 ("API field config"), §29 (`api.access`) · PDD §4, §14, §18, §21 · Public API — tiers,
      applications, keys, OAuth, gateway, masking, rate limits, metering, rollup, OpenAPI per tier.
      _Split from TASK-091 (overflow rule): the line carried a public API, a provider registry for ~25
      integrations, outbound webhooks and two consoles, and its acceptance line is about the first alone — now
      091a (this), 091b (invoicing + detection), 091c (provider registry + webhooks), 091d (admin consoles)._

  **What was built.**
  - **Tiers as data** (`api_plans`: included calls, per-minute rate, scopes, fields per resource, monthly price and
    currency; `draft → active ⇄ retired`, audited; **shipped empty** — Base/Enhanced/Premium are §39's "e.g." and
    exist only as the contract test's fixtures). `/admin/api/plans` refuses an uncatalogued field at its path.
  - **Applications and credentials** (`api_applications`, `api_keys`, `api_oauth_clients`): a business's
    application on a tier on sale and a served version (`api.supported_versions`), capped under an advisory lock;
    keys (`jk_…`) and OAuth client secrets (`jcs_…`) **shown once, SHA-256 stored**, scopes bounded by the tier,
    optional CIDR allow-list, capped under the application's row lock; revoke never gated; admin suspend/reinstate
    and revoke audited. `api.access` is asked **service-side with `consume: false`** of the owner's business plan
    at every creating write and — cached a minute — on every call (q746). New `permission.developer.manage`
    (business, module `developer`; Owner/Administrator by derivation, q748) and non-mutating `permission.api.read`.
  - **Gateway**: `/api/v1/public/{places,events,products,leads}[/:id]` and `/public/openapi.json` behind
    `@PublicApiRoute` — `@Public()`, `@SkipThrottle()`, `ApiKeyGuard` (key header or Bearer; `jat_` tokens from
    `POST /public/oauth/token`, client credentials, HTTP Basic or body, `AuthThrottle`, waived `no-principal`),
    scope, suspension, CIDRs, `version_retired`/`Deprecation`, `access_denied` with `can()`'s step, then a Redis
    per-minute window that **fails closed** (429 + `RateLimit-*` + `Retry-After`).
  - **Masking**: owners' ports `BUSINESS_PUBLIC_API` (published listings, active products on published listings),
    `PUBLIC_EVENTS` (`canView(null)`, published + cancelled, never the online link), `BUSINESS_LEADS` (the
    credential's own business, marking nothing viewed); `maskPublicRecord` makes an unsold field **absent, never
    null**; Places capped by `business.api_fields` (still empty, so a fresh install serves ids).
  - **Metering and rollup**: `HINCRBY` per served call → minutely `api-worker` flush into `api_usage_daily`
    (`GREATEST`, pairs put back on failure) → hourly `api_usage_monthly` **recomputed** from the days, overage
    priced by `FEE_ENGINE` `api_overage` with the **call count as the base** (q749), frozen at the first run after
    the month ends. New `public-api` queue claimed by `api-worker` (Helm snapshots regenerated).
  - **Per-tier OpenAPI**: `publicApiOpenApiFor` builds each tier's document from the same zod schemas and
    functions the response uses; public docs at `/developer/api-plans[/:slug/openapi.json]`.
  - **Portal API** `/businesses/:id/developer/*` (TASK-093 builds the screens); **admin API** `/admin/api/*`
    (TASK-091d builds the consoles; the nav now names 091d and asks `permission.api.read`).
  - **Also**: the ADR-054 bearer helper moved from `restaurant` to `common/` with `mintPrefixedSecret`;
    `x-jeiger-api-key`, `client_secret`, `clientSecret`, `access_token` redacted; the main OpenAPI document gains
    an `apiKey` scheme. `chore(deps)` patch upgrades (holds as before). An inherited red lint gate from P90e's
    last commit fixed first (`ce91cef`). No CLAUDE.md edit: the root file is mid-restructure in the working tree
    (the user's uncommitted `.claude/rules/` split), so the pattern this task adds is in the session report.

  **Commits.** `ce91cef` test(notification) the inherited lint fix, `58cc5e2` chore(deps), `5466a6c`
  feat(contracts) the public API, `e4f61b3` feat(api) owner read ports, `5ccb72c` feat(contracts) tier terms and
  keys, `06d3542` feat(api) the public API, `37ea022` test(api), `5812770` test lint fixes, `4225b5c` chore(admin) the
  nav, and this entry's docs commit.

  **Files.** `packages/contracts/src/{public-api.ts,config-keys.ts,rbac.ts,index.ts}`,
  `packages/contracts/test/public-api.test.ts`; `apps/api/src/migrations/1789008200000-CreatePublicApi.ts`;
  `apps/api/src/modules/monetization/public-api/**` (module, data module, jobs module, store, types, constants,
  errors, views, DTOs, access, plans, applications, credentials, gateway ×4, resources, usage ×3, controllers ×5,
  data-rights contributor, README); owner ports `modules/business/public-api/*`, `modules/event/public-api/*`,
  `modules/services/public-api/*` (+ store methods and module wiring); `apps/api/src/common/bearer-token.ts`
  (moved), restaurant imports; `apps/api/src/{app.module.ts,api-worker.module.ts,bootstrap.ts,
logging/redaction.ts,infra/queue/queue.constants.ts}`; `infra/helm/jeiger/{values.yaml,snapshots/*}`; tests
  `apps/api/test/modules/monetization/public-api/*` (4 files + support), `test/contract/openapi-tiers.e2e.test.ts`
  and `openapi-tier-{base,enhanced,premium}.json`, `test/integration/public-api.integration.test.ts`,
  `test/{requires-sweep,admin-routes}.e2e.test.ts`, `test/contract/{openapi-contract.e2e.test.ts,
openapi-surface.json}`, `test/quality/check-catalogues.snapshot.json`; `apps/admin/src/lib/nav.ts`; docs ADR-118,
  PRD §12 q746–q757, PDD §4/§5.1/§14/§21, feature map §7/§36/§39, module READMEs, `Pending_Tasks.md`.

  **Verification.**
  - `pnpm format:check` ✓ · `pnpm lint` ✓ · `pnpm typecheck` ✓ (13/13) — run after the last change.
  - `pnpm test` (turbo, concurrency 1): api **8,630 passed, 1 skipped, 11 failed** — all 11 in the untracked
    `test/quality/claude-md.test.ts` (the user's in-progress CLAUDE.md restructure, as at P90a–e); config 68,
    contracts 2,513, game 49, ui 302, ui-native 324, admin 433, business 303, web 662, mobile 343 — all passed.
  - Acceptance: **tier field-masking** — `maskPublicRecord` property test, the service test with the
    `business.api_fields` ceiling, and the contract test holding each tier's document to exactly its masked
    response; **rate limits** — limiter and guard tests (the 4th call in a minute is 429 with `resetsAt`, a broken
    Redis is 503); **metering rollup** — rollup property test (order/replay invariant), service tests (recomputed,
    frozen once closed, unpriced with no fee row) and the integration suite against a real `fee_schedule` row;
    **OpenAPI snapshot per tier** — `openapi-tier-{base,enhanced,premium}.json`.
  - Mutation checks: masking returning the whole record → 5 contracts + 5 api failures; the limiter never refusing
    → 2 failures; the rollup adding to the stored month → 2 failures. All restored.
  - Integration (Testcontainers, every migration): `public-api.integration.test.ts` 6/6 — CHECKs, the one-query
    credential join, the Redis window, flush `GREATEST`, rollup priced by a real row (20 calls, 15 over, 3 minor),
    close and freeze, erasure detaching the actor while the key keeps working.
  - Sweeps: `requires-sweep`, `admin-routes`, `public-routes`, `route-shadowing`, `composition-roots`,
    `coverage-exclusions`, `check-catalogues`, `redaction`, `throttle-buckets`, the OpenAPI contract — green.
  - **Live walk** (`db:migrate` as `jeiger_api` + `db:seed`; `dist/main.js` + `dist/worker.js`): an owner gets 403
    on `/admin/api`; an uncatalogued tier field → 422 at `fields.places.0`; `/developer/api-plans` lists both tiers;
    a scope the tier does not sell → 422 `scopes.0 not_in_plan`; with `business.api_fields` empty a Base key reads
    `{id}` only; after opting in `[name, phone, website]` a Premium key reads name/phone/website (email withheld by
    the ceiling) and `/public/openapi.json` describes exactly `id,name,phone,website`; moving the application back
    to Base narrows the same key to `name` and refuses `events:read` (403 `scope`); the 4th Base call in a minute →
    429 with `Retry-After: 12` and `resetsAt` the next minute; a bad cursor → 400 `bad_cursor`; an OAuth token by
    HTTP Basic narrowed to `places:read`, TTL 3600, and a wrong secret → 401; neither secret is in PostgreSQL; a
    revoked key → 401 while the token still answers 200; suspension → 403 `suspended`, then reinstate; the flush
    copied 9 calls, and the rollup priced 7 over at 20,000 bps = 14 minor units, citing the fee row; `admin_audit`
    holds plan create ×2, status ×2, suspend, reinstate; a Read-only Auditor reads (200), cannot write (403) and sees
    no secret. Found by the walk: every repeatable job that falls due while the worker boots is dead-lettered before
    the database connects (platform-wide, q757; nothing lost). Config rows, tiers and the fee row restored.
