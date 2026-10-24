- [x] TASK-035 · 2026-09-12 · PDD §18 · CLAUDE.md (Testing & quality gates, Authorization) · PRD §8 NFR · 50 files (16 new test suites, 5 new docs, 1 new seeder, 2 new src modules) · coverage 88.98/80.24/87.86/90.36 across unit **and** integration with the floor enforced; `@Requires` sweep over the shipped router; OpenAPI contract digest committed; k6 at 10× recorded with one threshold crossing explained; `pnpm audit --audit-level=high` clean after fixing three reachable advisories; eleven ASVS L2 findings recorded, nine fixed

  **Prompt:** P35. **Gates run on this machine:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`, `pnpm --filter api test:cov` (both projects), `pnpm audit --audit-level=high`, two k6 runs. **Gates specified and not run:** the three Playwright suites and Detox — see _Known and accepted_.

  ### What the task found, which is most of what it did

  Four gates CLAUDE.md states were not the gates the repository applied.

  1. **The coverage floor measured a shrinking fraction of the service.** `vitest.config.ts` excluded sixteen `src/modules/*` folders as "empty stubs until their own prompts". Seven had since been filled — `ai`, `analytics`, `commerce`, `event`, `feed`, `monetization`, `search`: about 21,000 lines — and no prompt had removed its line.
  2. **The floor was measured against the wrong suite.** `test:cov` ran `--project unit` only, where every TypeORM store and every thin admin controller is never invoked: `business.store.ts` read **0 of 111 branches** while `business.integration.test.ts` exercised it against real PostgreSQL. Branches sat at **70.83%**.
  3. **"`@Requires` on every mutating endpoint" was enforced by nobody**, and is not satisfiable as written: 121 of 243 mutating routes carry no capability, and `POST /auth/login` has no principal to resolve one for.
  4. **The published OpenAPI schema was not a gate at all.** 105 authenticated operations documented no 401, 145 operations with a body documented no 400, nine authenticated routes published no bearer requirement and one public route claimed one, six documented no success response, and not one documented error response said what its body contained.

  Plus three **reachable high-severity advisories** in `multer`, on the only multipart endpoint in the service, and one real defect in the Stripe client.

  ### Coverage

  The floor now runs over both projects and over nineteen modules. `test/coverage-exclusions.test.ts` makes the rule mechanical rather than remembered: **a module folder may be excluded only while it contains no TypeScript**, every other exclusion is named there with the reason it is not unit-testable, and the 80/80/80/80 thresholds are read off the imported config so they cannot be quietly lowered.

  Re-including the seven modules dropped branches to **74.56%**. Sixteen new suites took it to **80.24%**, over code nothing had reached: `stripe.client.ts` (3 of 136 branches), the three AI provider adapters, billing/refunds/disputes, the finance read model's arithmetic, and nine controllers' projections and error mappings.

  The two projects are now **sequenced** (`sequence.groupOrder`): sixteen unit forks saturating the machine while an integration test waits thirty seconds for an email through Mailpit is a gate that fails on the hardware rather than on the code, and it did once.

  ### The four new sweeps and gates
  - **`test/requires-sweep.e2e.test.ts`** — every mutating route carries `@Requires`, or `@RequiresPermission`, or a waiver whose _shape it matches_: five reasons, each asserting something (`no-principal` must be `@Public()`, `self-service` must not be), each waived handler must still genuinely carry no gate, and the controller's own file must document the decision. Five controllers gained that missing paragraph.
  - **`test/contract/openapi-contract.e2e.test.ts`** + `openapi-surface.json` — a 194 kB digest of what a _client_ depends on, regenerated deliberately with `UPDATE_OPENAPI_SNAPSHOT=1`, plus nine invariants a snapshot cannot state. One of them — `@ApiBearerAuth()` agrees with `@Public()` on every route, both directions — is what found the ten annotation defects.
  - **`test/coverage-exclusions.test.ts`** — above.
  - **`test/infra/workflows.test.ts`** — every action pinned to a 40-character SHA with a version comment, `permissions: {}` at workflow level, `permissions` and `timeout-minutes` on every job, and the seven gate commands still present. `ci.yml`'s header stated three rules and nothing enforced any of them.

  `test/support/route-sweep.ts` is the shared walk the admin sweep and the capability sweep both use, instead of two copies of the same reflection.

  ### Defects fixed in source

  | Where                               | What                                                                                                                                                                                                                                                 |
  | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `pnpm.overrides`                    | `@nestjs/platform-express@12.0.1` pins `multer@2.2.0` exactly; three DoS advisories were reachable from `POST /media`. Forced to `2.3.0`.                                                                                                            |
  | `stripe.client.ts`                  | `error.decline_code ?? null` is **dead**: the SDK's `StripeCardError` constructor does `raw.decline_code ?? ''`, so a caller branching on `declineCode !== null` saw an empty string as a present reason.                                            |
  | `openapi-global-responses.ts` (new) | 401 on every operation with a `security` requirement, 400 on every operation with a body, and the `ErrorResponseDto` envelope on every documented 4xx/5xx with no body of its own. Fills gaps, never overwrites; leaves `/health/ready`'s 503 alone. |
  | ten controllers                     | Nine authenticated routes gained `@ApiBearerAuth()`; `GET /media/:id` lost a class-level one it inherited while being `@Public()`.                                                                                                                   |
  | six operations                      | Gained the success response they documented none of.                                                                                                                                                                                                 |
  | `packages/config/oxlint/base.json`  | `typescript/no-explicit-any` and `typescript/ban-ts-comment` are now errors. Both were already true of every file and neither was enforced.                                                                                                          |

  ### Load, at 10×

  `docs/quality/phase1-load.md`. "10× expected traffic" has no number behind it in any document (PRD §12 q182), so the run states its assumption: 20 concurrent readers expected, **200 measured**.

  ```
  20 (baseline)  58.29 req/s   first p95  36.41ms   next p95  36.07ms
  60 (3x)       145.82 req/s   first p95 164.17ms   next p95 165.67ms
  200 (10x)     206.41 req/s   first p95 803.12ms   next p95 807.30ms
  ```

  Zero failures, 100% cursor resolution, every page full at 20 cards across 21,845 requests. **`masonry_next_page_ms` p95 < 500 ms is crossed**, and three things in the numbers say it is one process at saturation rather than a regression: the two page kinds report the _same_ distribution despite being different work, a 3× run is nowhere near the threshold, and throughput flattens at ~206/s while offered load rises 10×. Sizing the HPA is P38's, and the table is its input.

  `pnpm --filter api db:seed:load` is new: P23 recorded a baseline against a 900-product fixture and committed the numbers but **not the fixture**, so the run was not reproducible.

  ### Security

  `docs/security/phase1-review.md` — six ASVS 4.0 L2 chapters walked requirement by requirement (V2 authentication, V3 session, V4 access control, V5 validation, V12 files, V7 logging, plus V1/V9/V14). **Eleven findings, nine fixed.** Two accepted with the conditions under which they stop being acceptable:

  - **No breached-password check** (ASVS 2.1.7). Every option is a product decision the documents do not make — a third-party call in the registration path, or an embedded corpus of a size somebody has to choose. PRD §12 q180, and it has to be answered before the production release.
  - **Session revocation fails open on an unreachable Redis**, bounded by `security.access_token_ttl_minutes` (capped at an hour). Deliberate: the alternative logs out every user of the platform on a Redis blip, including the operators fixing it.

  The document's last section states what the review is _not_: a self-review, a code review rather than a running-system test, and five ASVS chapters not walked.

  **Verification**

  ```
  (all four run after the repository-wide Prettier sweep in the commit beside
  this one, which is what says no line-rewrap changed a meaning)

  $ pnpm lint             Tasks: 10 successful, 10 total
  $ pnpm typecheck        Tasks: 13 successful, 13 total
  $ pnpm test             Tasks: 13 successful, 13 total
  $ pnpm format:check     All matched files use Prettier code style
  $ pnpm --filter api test:cov
                          Test Files  284 passed (284)
                               Tests  5173 passed | 7 skipped (5180)
                            Duration  629.99s
                          All files | 88.98 stmts | 80.24 branch | 87.86 funcs | 90.36 lines
                          (exit 0 — all four thresholds met)

  $ pnpm audit --audit-level=high            exit 0
  $ pnpm audit                               4 moderate, all in apps/mobile dev
                                             dependencies plus cassandra-driver>adm-zip

  $ UPDATE_OPENAPI_SNAPSHOT=1 pnpm --filter api test -- test/contract
                          16 passed — 333 paths, 421 operations, 194 kB digest

  $ PRODUCTS=9000 pnpm --filter api db:seed:load
                          6 listings, 9000 products, one in 6 featured.
                          9000 are servable by the masonry feed.

  $ docker run ... -e VUS=200 grafana/k6 run - < apps/api/test/load/masonry-pagination.k6.js
                          21845 checks, 0 failed; 3 of 4 thresholds passed
  $ docker run ... -e VUS=60  ...
                          15460 requests, 0 failed; 4 of 4 thresholds passed
  ```

  **Files touched**

  - **New tests (16 suites, 1 helper, 1 snapshot):** `test/support/route-sweep.ts`; `test/requires-sweep.e2e.test.ts`; `test/coverage-exclusions.test.ts`; `test/infra/workflows.test.ts`; `test/contract/{openapi-contract.e2e.test.ts,openapi-surface.json}`; `test/common/{openapi-global-responses,query-array.decorator}.test.ts`; `test/modules/business/{admin-business-queues.controllers,admin-businesses.controller,business-listing.controller,business-submissions.controllers,businesses.controller,products.controller-internals}.test.ts`; `test/modules/content/{admin-collections.controller,collections.controller,reviews.controllers}.test.ts`; `test/modules/commerce/{stripe.client,billing-refunds-disputes,finance-read-model,me-subscriptions.controller,money-consoles,webhook-entry-and-archive,commerce-data-rights}.test.ts`; `test/modules/ai/provider-adapters.test.ts`; `test/modules/entitlement/plan-pricing.service.test.ts`; `test/modules/notification/push-http.test.ts`; `test/modules/profile/spotify-http.client.test.ts`.
  - **New src:** `src/common/openapi/{error-response.dto.ts,openapi-global-responses.ts}`; `src/infra/database/scripts/seed-load-fixture.ts`.
  - **Edited src:** `src/bootstrap.ts` (exported `buildOpenApiDocument`, `extraModels`); `stripe/stripe.client.ts` (decline code); ten controllers (`@ApiBearerAuth()`, success responses, waiver paragraphs) across `business`, `content/media`, `entitlement`, `event`, `identity` (×4), `notification`, `profile`, `trust`.
  - **Config:** `apps/api/vitest.config.ts` (exclusions, `groupOrder`), `apps/api/package.json` (`test:cov`, `test:cov:unit`, `db:seed:load`), `turbo.json`, root `package.json` (`multer` override), `packages/config/oxlint/base.json`, `.github/workflows/ci.yml` (coverage in the Docker job, artifact upload, the `e2e` job).
  - **Docs:** `docs/quality/{phase1-coverage.txt,phase1-load.md}`, `docs/security/phase1-review.md`, `docs/security/dependency-exceptions.md`, `docs/adr/ADR-042-phase1-quality-gate.md` + `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 questions 180–183), `Pending_Tasks.md`.
  - Reverted the formatting-only churn a broad `prettier --write` had made to 23 files this task did not otherwise touch, keeping the repo convention that only a task's own files are reformatted.

  **Known and accepted**

  - **The three Playwright suites were not run in this session, so "all gates green in CI" is wired rather than observed.** The specs exist from P28–P33 and each skips itself with the commands to fix it when it cannot reach an API. A new CI `e2e` job brings up the documented developer stack (`pnpm infra:up`, migrate, seed, `keys:dev`, `api-core`, then all three suites with Chromium and WebKit) and is required by the `ci` summary job — but it has never executed, so its first run may need a fix. Running it here needs three Next.js standalone builds plus seeded accounts per suite, which did not fit this session. **PRD §12 q167 already owns the Detox half**, which needs an Android emulator and an instrumentation runner that `@config-plugins/detox` does not yet publish for SDK 57.
  - **Branches clears the floor by about 24 branches.** Thin on purpose: the remaining gaps are TypeORM query-builder chains, and testing those with fakes measures the fake. `docs/quality/phase1-coverage.txt` names the five files a prompt needing margin should start with.
  - **`pnpm test:cov` now needs Docker**, so there is no fast command that enforces the floor; `test:cov:unit` is the fast report with thresholds deliberately off. PRD §12 q183 records the `--merge-reports` alternative and its cost.
  - **The load numbers are one process on a shared workstation**, which is the opposite of the deployment PDD §16 describes. Treat them as a shape and a knee, not a capacity figure.
  - **Two of PDD §18's load scenarios are unrun because their subjects do not exist**: 1,000 concurrent Colyseus rooms (P59) and the notification burst on cycle open (P60).
  - The Mailpit pipeline test failed once, under the parallel-project run, before `groupOrder` was added; it has passed on every run since.
  - The palette contrast defect is unchanged and still `test.fail()` (P28's). Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since TASK-001.
