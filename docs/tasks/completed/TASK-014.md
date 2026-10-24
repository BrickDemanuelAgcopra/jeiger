- [x] TASK-014 · 2026-09-08 · PLAN-1, PLAN-2 · 43 files (contracts, `modules/entitlement`, migration, docs) · unit 1826/1826 · integration 188/188 · coverage 91.26% statements / 82.21% branches

  **Prompt:** P14 · **Commits:** `39eb9b8` feat(contracts): plans, the entitlement matrix and the can() client SDK, `d1476d6` feat(entitlement): plan tables, the can() resolver, @Requires and /me/can, plus the test and docs commits below.

  **What shipped**

  PDD §6's pipeline had five of its six steps already built and nothing calling
  them in order. This prompt adds step 4 (the plan matrix), step 6 (quotas) and
  `EntitlementResolver`, which runs the six — `flag → geo → mode → plan → role →
quota` — plus `@Requires()`, `GET /me/can`, the `PLAN-1` plan builder and the
  client SDK.

  **Files touched**

  - `packages/contracts/src/` — **new** `plans.ts` (the four PDD §5.2 tables' shapes,
    `entitlementValueSchemaFor`, `mergeEntitlementValues`, `PLAN_CATALOGUE`),
    **new** `entitlement-client.ts` (the SDK); edited `entitlement.ts`
    (`ResolvedEntitlement`, `ResolvedMatrix`), `rbac.ts` (`permission.plan.read`
    / `permission.plan.edit`), `config-keys.ts` (six `entitlement.*` / `quota.*`
    keys), `index.ts`
  - `packages/contracts/test/` — **new** `plans.test.ts`, `entitlement-client.test.ts`
  - `apps/api/src/modules/entitlement/` — **new** `entitlement.constants.ts`,
    `eligibility-registries.module.ts`, `entities/{plan,plan-entitlement,user-subscription,quota}.entity.ts`,
    `matrix/{entitlement-cache,upgrade-path,entitlement-matrix.service,subscription-changed.listener}.ts`,
    `quota/{quota-period,quota.service,quota.jobs,quota.scheduler,quota.processor}.ts`,
    `can/{entitlement-context,entitlement-resolver.service,requires.guard,requires.decorator,entitlement.interceptor,entitlement.decorator,me-can.controller,dto/can.dto}.ts`,
    `plans/{plan.service,admin-plans.controller,dto/plans.dto,seed/plan-defaults}.ts`;
    rewritten `entitlement.module.ts` (now `forRoot({processors})`) and `README.md`
  - `apps/api/src/` — **new** `migrations/1789000700000-CreatePlansAndQuotas.ts`;
    edited `app.module.ts`, `api-worker.module.ts`, `infra/database/entity-registry.ts`,
    `infra/database/scripts/seed.ts`, `infra/redis/redis.types.ts` (`RedisQuotaCounter`),
    `modules/config/config.module.ts` (imports the registries module, not the dynamic one)
  - `apps/api/test/` — **new** `modules/entitlement/{support/fakes,entitlement-resolver,entitlement-matrix,upgrade-path,quota-period,quota.service,quota.processor,requires.guard,me-can.controller,plan.service,plans.dto,admin-plans.controller,plan-defaults}.test.ts`
    and `integration/entitlement.integration.test.ts`; edited `admin-routes.e2e.test.ts`,
    `infra/port-compatibility.test.ts`, `vitest.config.ts`
  - Docs — **new** `docs/adr/ADR-021-entitlements-and-quotas.md`; edited `docs/adr/README.md`,
    `docs/JEIGER_PRD.md` (§12 questions 33–35 and their §12.1 rows)

  **Acceptance criteria, executed**

  ```
  pnpm lint          10 tasks successful · oxlint 0 warnings 0 errors on 445 api files
  pnpm typecheck     12 tasks successful
  pnpm test          12 tasks successful · api 1826/1826 in 106 files · contracts 411/411 in 20
  pnpm --filter api test:integration
                     13 files, 188/188 under Testcontainers (Postgres, Redis, Cassandra,
                     OpenSearch, MinIO); `entitlement.integration.test.ts` 29/29
  pnpm --filter api test:cov
                     Statements 91.26% · Branches 82.21% · Functions 92.39% · Lines 92.18%
  ```

  - **every deny reason and their order** — `entitlement-resolver.test.ts`, 29 tests. Each of the
    six steps is made to fail together with every step below it; the test asserts both that the
    earlier reason wins and that no later step was consulted, which is what makes step 6's position
    load-bearing rather than incidental.
  - **quota reset with fake timers** — `quota.service.test.ts`. `vi.setSystemTime` across a weekly
    boundary refills the allowance with no job having run, because the period start is in the Redis
    key; a second test asserts unused credit does _not_ carry over.
  - **cache invalidation** — `entitlement-matrix.test.ts` (unit) and
    `entitlement.integration.test.ts` (against a real Redis): a purchase made while the entry is
    warm is invisible until `subscription.changed` drops it, and the entry carries a TTL ≤ 60s.
  - **403 `{reason:'plan', upgradePath}` for a Free user** — `requires.guard.test.ts`, through a
    real Nest router, the real exception filter and the real interceptor.

  **Things worth knowing**

  - **The entitlement matrix ships empty, and that is the decision of this prompt.** Feature map §29
    names the fourteen plans and lists roughly forty capabilities the matrix must _cover_; it states
    no cell, no allowance and no price. So `plans` seeds fourteen rows and `entitlements` seeds
    **zero**, and every gated capability on a fresh database denies with reason `plan`. The
    alternative — deriving six hundred cells from the tier ordering the plan names imply — would
    ship answers to a product question as behaviour. Recorded as PRD §12 question 33, asserted by a
    test in both the unit and the integration suite.
  - **Consumers and businesses get a free tier; organizers do not.** `PLAN-1` names "Free" and
    "Free page" and names no free organizer rung, so `defaultPlanSlug('organizer')` is `undefined`
    and an organizer with no subscription resolves against no plan. Inventing one to make the shape
    symmetrical would be inventing a product (PRD §12 question 35).
  - **`EntitlementModule` becoming `forRoot({processors})` broke `ConfigModule`'s static import,
    and `composition-roots.test.ts` is what would have caught it.** `ConfigModule` imported the
    class for `GeoEligibilityRegistry`, and importing a dynamic module's bare class provides
    nothing — `notification-worker`, which loads `ConfigModule` for `ConfigStore` alone, would not
    have started. The registries now live in their own `@Global()` static
    `EligibilityRegistriesModule`. This is the second time that exact failure mode has appeared;
    the first was P12.
  - **The DST arithmetic was wrong on the first draft and the tests caught it.**
    `instantOfLocal` measured its correction against the _guess_ rather than the _target_, so the
    second convergence pass applied the zone offset twice — four hours in New York, one in Berlin,
    both in the direction that hands somebody an extra period. Four tests failed; the fix is one
    line and the reason is now in the function's header.
  - **`RolesGuard`'s refusal names nothing and `RequiresGuard`'s names its reason**, which is a
    deliberate asymmetry rather than an inconsistency: an admin route's refusal is a map of the
    internal surface to somebody who should not have one, while a consumer's `plan` denial is a
    thing the product wants to tell them.
  - **`consume` fails closed and `peek` fails open.** A consume is the mutation's gate — a quota
    that stops applying during a Redis blip is not a quota. A peek only decides what a screen
    renders, and the mutation behind the button re-runs the whole pipeline, so hiding every metered
    control during a cache blip would be the worse outage.
  - **`pnpm -r outdated` reported nothing at session start**, so no dependency was added or
    upgraded; the module uses only packages already pinned.
  - **`pnpm format:check` was already failing before this task and still is.** At `deac342` — P13's
    final commit — Prettier reported **74** unformatted files, so CI's `quality` job (`ci.yml:108`)
    has been red on that step since before P14. Every file this task touched is now formatted,
    which happened to fix seventeen of them; **57 files it did not touch remain**, all from earlier
    prompts. Reformatting them is one `pnpm format` away but is a 57-file diff unrelated to
    `PLAN-1`/`PLAN-2`, so it is left for a commit of its own rather than folded in here.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds.
    Unchanged since TASK-001.
