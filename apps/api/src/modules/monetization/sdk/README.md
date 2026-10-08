# `monetization/sdk` — SDK licensing

**PRD areas:** `MON-4` ("SDK licensing") · **Implemented by:** P107 · TASK-107c · **Source of truth:** feature
map §39 "Third-party technology / SDK licensing", PDD §4, §5.2, §21, ADR-172, ADR-173, PRD §12 q1187–q1197

JEIGER licenses its engines to third parties. A **licensee** is a live business `integration` partner. JEIGER
issues it **licences** (engines, a per-minute limit its keys share, a term of UTC days); the licensee mints
**`jsk_` keys** and its servers call the **engine routes**, each a pure function of the body. Every served
call is **metered** per licence, engine and day. **TASK-107d** bills it ([`billing/`](billing/), ADR-173): one
`licence` invoice per ended month on its metered calls (the `sdk_licence` row keyed on the licensee), one
`rev_share` statement per month the licensee declares a gross for (`sdk_rev_share`, capped at the gross),
both charged hourly through commerce's `SDK_BILLING` to the licence's payer; a decline makes the licence
`past_due` and the gateway answers its keys 402 until the bill is paid by hand. The console and the
dashboard are TASK-107e/f.

## Shape

| Piece                 | Where                                      | What                                                                                 |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Licences              | `sdk-licences.service.ts`                  | issue (flag, `SDK_LICENSEES`), terms, `draft → active ⇄ suspended → ended`, `heldBy` |
| Keys                  | `sdk-keys.service.ts`                      | mint (shown once, SHA-256, capped under the licence lock), list, revoke              |
| Engines               | `engines/sdk-engines.service.ts`           | `judgeRpsMatch`, `rankForLicensee`, `aggregateRatings` — nothing injected            |
| Gateway               | `gateway/sdk-caller.resolver.ts`, `…guard` | `@SdkEngineRoute(engine)`: flag, key, in force, licensee, engine, address, limit     |
| Limiter               | `gateway/sdk-rate-limiter.service.ts`      | one Redis minute per licence; fails closed                                           |
| Meter                 | `gateway/sdk-meter.service.ts`             | `HINCRBY` per served call; the flush copies with `GREATEST`                          |
| Rollup                | `sdk-usage.service.ts`                     | recompute each licence's month per engine hourly, close ended months                 |
| Jobs                  | `sdk-jobs.module.ts`                       | `sdk` queue, `api-worker` only: flush (minutely), rollup (hourly)                    |
| Store and data rights | `sdk.store.ts`, `sdk-data.module.ts`       | every SQL statement; `AUTH-6` detaches actors, in both roots                         |

Routes: `/admin/sdk/licences/*` (read `permission.api.read`, write `permission.api.manage`, audited),
`/businesses/:businessId/sdk/licences/*` (`permission.developer.manage` at the business), and
`POST /public/engines/{rps/matches, matching/rankings, reviews/aggregates}` (a licence key).

## Rules worth knowing before changing anything

- **A licence key is not a public-API key.** `jsk_` keys live in `sdk_keys`; the data gateway refuses them
  before any lookup (`looksLikeApiSecret(…, 'jk_')`) and this gateway refuses a `jk_` key the same way. Do not
  move licences into `api_applications`: an application is a tier, and a licence key must never read JEIGER
  data (ADR-172 §3).
- **The engines read nothing.** `SdkEnginesService` is built with no store, port, config or Redis, and
  `sdk-engines.test.ts` greps it. The caller states every rule; JEIGER's own `rps.best_of`, `dating.weights`
  and `review.min_reviews_for_display` are its product's settings, not a licensee's.
- **Only a served call is metered.** `SdkMeterInterceptor` counts after the handler answered; a refusal by
  the guard, the pipe or the engine is never counted. The guard takes the rate unit before the body is
  validated (the public API's order), so a refused body uses the limit without being billed.
- **Redis counts, PostgreSQL keeps.** `GREATEST` on the daily copy, a month recomputed from every daily row
  and frozen once `closed` — by the store (`WHERE status = 'open'`) and by the rollup, which adds no engine to a
  closed month. TASK-107d invoices a month only once its usage is final (no open row; rolled up, or no
  daily row at all).
- **`past_due` is a column, not a state.** Paying the last failed bill ends it; never revoke a key or
  suspend a licence for money. The gateway asks it straight after "in force" (402, unmetered).
- **Another business's licence is `not_found`.** Every licensee route goes through `heldBy`; keep that answer
  identical to "there is none".
- **The partner is asked through `SDK_LICENSEES`** (`affiliates/`, `@Global()`); this folder never reads
  `partners`, and `sdk_licences.partner_id` has no foreign key (ADR-172 §1).
- Revoking a key, suspending or ending a licence and reading usage are never gated by `sdk_licensing`.
