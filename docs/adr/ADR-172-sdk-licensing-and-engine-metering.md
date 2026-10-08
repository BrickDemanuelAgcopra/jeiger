# ADR-172 — SDK licences, their keys, the engine routes and their metering

- **Status:** Accepted
- **Date:** 2026-10-08
- **Task:** P107 · TASK-107c
- **Refs:** PRD `MON-4` ("SDK licensing") · feature map §39 row "Third-party technology / SDK licensing (RPS
  game engine, matching engine, review engine embedded in partner apps)" — "SDK license manager, keys, usage
  metering, revenue-share" · PDD §4 (`monetization`), §5.2, §21 · ADR-054 (bearer secrets), ADR-118 (the
  public API's gateway and meter), ADR-138 (a third owner was foreseen), ADR-164 (the partner registry) · PRD
  §12 q1187–q1192 (new)

## Context

§39 sells JEIGER's engines to third parties: a licensee embeds the RPS game engine, the matching engine or
the review engine in its own app, holds keys, is metered, and shares revenue. TASK-107 was split before any
code; this task is the licence manager, the keys, the engine routes and their metering. Billing and the
rev-share statement are TASK-107d, the screens TASK-107e/f.

The line said "keys as public-API applications of a new owner", and ADR-138 had written that a third owner
would be "a column, a CHECK, a branch in `ApiAccessService` and `ownerOf`, and a scope rule". Reading the
public API again before writing anything showed why that does not fit:

- **An application is a tier.** `api_applications.api_plan_id` is `NOT NULL`; the credential join, the
  rate limit, the scopes (`planSellsScope` needs the tier to sell a resource's fields), the monthly rollup
  (`included_calls`, `api_overage`), invoices and `past_due` all read it. A licence has none of these: its
  engines are its terms, its price is a `fee_schedule` row (107d), and it has no allowance.
- **A licence key must never read JEIGER data.** §39 sells the engines, not the marketplace. A licence
  application on the data gateway would be one tier edit away from reading places and leads.
- **Usage is per engine, not per resource.** `api_usage_daily.resource` is CHECK-bound to the four data
  resources and the monthly row is shaped for overage.

## Decision

### 1. A licensee is a live business `integration` partner (q1187)

The partner registry (ADR-164) already names a third party JEIGER contracts with; its `integration` kind is
"integration partners such as ordering providers" — a technology partner. A licence is issued to an
`integration` partner that **is a business** (`partners.business_id`), because the licensee's keys and usage
live on that business's dashboard (TASK-107f), and that partner must not be terminated. The SDK reads the
partner through a new port, `SDK_LICENSEES` (in `affiliates/`, the `BRAND_PARTNERS` shape); it never reads
`partners`. `sdk_licences.partner_id` has **no foreign key** onto `partners` (the `transactions.brand_id`
precedent): partners are never deleted, and suites that take the affiliates migration down per test would
otherwise have to take this one down first.

### 2. A licence is JEIGER's, issued by an administrator (q1188)

`sdk_licences`: the partner, a name, the **engines** it covers (`rps`, `matching`, `reviews`, at least one),
a per-minute **rate limit** shared by its keys, and a **term** of UTC days (`starts_on`, an inclusive
`ends_on` or none). `draft → active ⇄ suspended`, and `ended` from any of them, for good; suspending and
ending need a reason. Every write is audited (`/admin/sdk/licences`, read `permission.api.read`, write
`permission.api.manage` — the API Plans pair, since the console puts licences beside API Plans & Metering).
A licence is **in force** when it is `active` and today lies in its term (`sdkLicenceInForce`, pure).
Nothing is priced here.

### 3. Its keys are the public API's kind of secret, in their own table (q1189)

`sdk_keys` hold ADR-054 bearer secrets with their own visible prefix, **`jsk_`**: shown once, SHA-256 at
rest, an address allow-list (`addressAllowed`, reused), `last_used_at` written at most every five minutes,
revocation a status with its instant. They carry **no scopes** — the licence's engines are what a key may
call — and there are no OAuth clients. The licensee mints and revokes them from its dashboard
(`/businesses/:businessId/sdk/licences/:licenceId/keys`, `permission.developer.manage`, the developer
portal's permission); an administrator can revoke any (audited). Live keys are capped per licence
(`sdk.keys_max_per_licence`, 5) under the licence's row lock. Minting asks the `sdk_licensing` flag and
refuses an ended licence; revoking is never gated.

Because the prefixes differ (`jk_` is not a prefix of `jsk_`), the data gateway's `looksLikeApiSecret`
refuses an SDK key before any lookup, and the engine gateway refuses an API key the same way: the two
doors cannot be crossed by a key or by a tier edit.

### 4. The engines compute over the caller's input and nothing else (q1190)

`POST /api/v1/public/engines/rps/matches`, `…/matching/rankings`, `…/reviews/aggregates`. Each is a pure
function of the request body, in `@jeiger/contracts` beside the code JEIGER itself runs:

- **RPS** judges a match from commit-reveal cycles: each seat's reveal is checked against its commit
  (`verifyRpsReveal`); a missing or forged reveal is no pick; `resolveCycle`, `scoreAfter` and
  `matchWinner` decide it under the caller's `bestOf` and double-no-pick policy. A cycle after the match is
  decided is refused.
- **Matching** ranks the caller's candidates with `rankCandidates` under the caller's weights and seed.
- **Reviews** aggregates the caller's ratings with `visibleAggregate` and a histogram under the caller's
  scale and display threshold.

The caller states every rule: JEIGER's own `rps.best_of`, `dating.weights` and
`review.min_reviews_for_display` are never read, and no store or port is injected into the engine service
(a test greps for it). Inputs are bounded by constants that protect memory, not product rules. Nothing of a
request is stored or logged but its count.

### 5. A served call is one unit, per licence, engine and day (q1191)

The engine gateway counts a call only after the handler answered 2xx (the `MeterInterceptor` rule). Redis
holds the counters (`sdk:meter:<day>:<licenceId>`, field = engine) and a dirty set; the minutely flush
(`sdk.flush_cron`) copies them into `sdk_usage_daily` with `GREATEST`, so a replayed flush neither lowers
nor doubles. The hourly rollup (`sdk.rollup_cron`) recomputes each licence's month per engine from the
daily rows into `sdk_usage_monthly`, never increments it, and closes a month at the first run after it
ends; a closed month is never written again — TASK-107d invoices closed months. The licensee reads its
usage at `…/licences/:licenceId/usage?month=`, the console at `/admin/sdk/licences/:licenceId/usage`. The
queue is `sdk`, drained by `api-worker` alone.

### 6. The gateway's order, and what stops a key (q1192)

`@SdkEngineRoute(engine)`: `@Public()` (a server, not a person) and `@SkipThrottle()` (the licence's own
limiter replaces the address bucket). In order: the `sdk_licensing` flag (403 `flag`); a live `jsk_` key
(401 `invalid_credential`); the licence in force (403 `licence_not_in_force`); the licensee partner active
(403 `licensee_not_active`, cached a minute in Redis, so a suspension stops calls within a minute); the
engine licensed (403 `engine_not_licensed`); the address allowed (403 `address_not_allowed`); the
licence's per-minute window (429 `rate_limited`, 503 `unmetered` when Redis cannot count — fail closed).
The key and licence rows are read on every call, so revoking a key or suspending a licence takes effect at
once. The window is taken before the body is validated (guards run before pipes), so a body the engine
refuses uses a unit of the limit but is never metered — the public API's order. `requires-sweep` waives the
engine routes under a new reason, `licence-key`, which holds that every route of the controller is an
`@SdkEngineRoute`.

## Consequences

- The public API is untouched: no owner type, no tier, no wire change; its eleven suites are unaffected.
- The two gateways share helpers (`credentialOf`, `addressAllowed`, `mintPrefixedSecret`), not tables.
- TASK-107d prices `sdk_usage_monthly`'s closed months and the licence itself by `fee_schedule` and raises
  the rev-share statement; a declined charge suspends the keys (a billing status beside the licence's).
- An individual (account) licensee, per-engine rate limits, metering by input size and more engine
  operations are open (q1187–q1191).

## References

`packages/contracts/src/sdk-licensing.ts` · `apps/api/src/migrations/1789011800000-SdkLicensing.ts` ·
`apps/api/src/modules/monetization/sdk/` · `apps/api/src/modules/monetization/affiliates/sdk-licensees.{port,provider}.ts` ·
`apps/api/test/integration/sdk-licensing.integration.test.ts`
