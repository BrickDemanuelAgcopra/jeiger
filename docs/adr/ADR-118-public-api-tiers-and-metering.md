# ADR-118 — The public API: tiers as data, a gateway that is the whole authentication, metering Redis counts and PostgreSQL keeps

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P91 · TASK-091a
- **Refs:** PRD `INT-1`, `MON-3`, `MON-1` · feature map §36 row 2, §39 ("Places-style API monetization"), §7
  ("Public Places-style API exposure … API field config"), §29 (`api.access`) · PDD §4 (`monetization`: "API
  metering"), §14, §18 ("OpenAPI schema tests for public API tiers") · ADR-026 (`business.api_fields`), ADR-054
  (bearer credentials), ADR-087 (the ads meter and invoice) · PRD §12 questions 746–756

## Context

P91's line carried four deliverables: the public API (applications, keys, OAuth clients, versions, per-tier
rate limits, field exposure, metering, rollup, overage, invoicing, abuse controls, a developer portal), a
provider registry for ~25 integrations, outbound webhooks, and two consoles. Its acceptance line — tier
field-masking; rate limits; metering rollup; OpenAPI snapshot per tier — is about the first alone. Under
`Pending_Tasks.md`'s overflow rule it was split: **TASK-091a** (this ADR) is the public API core; 091b invoices
it and adds detection; 091c is the provider registry and outbound webhooks; 091d the consoles. The developer
portal's screens were already TASK-093's.

The documents fix very little: §39 gives the plan builder three properties — "included calls, rate limits,
fields per tier" — and one stream, `api_overage`; §36 names four APIs; PDD §14 says "API keys, scopes,
metering". Everything else below is a decision, and the ones a product owner may want back are PRD §12
q746–q756.

## Decision

### 1. Placement

PDD §4 files "API metering" under `monetization`, so the code is `modules/monetization/public-api`, split along
the deployables (P65/P90a): `PublicApiDataModule` (store + `AUTH-6` contributor) in **both** roots,
`PublicApiModule` (gateway, portal, docs, admin) in `api-core`, `PublicApiJobsModule` (flush, rollup) in
`api-worker`. `MonetizationModule` stays `@Global()` and import-free — the fee engine every module asks must not
drag `ServicesModule` into every composition root.

### 2. A tier is an `api_plans` row, and none ships

A tier holds exactly §39's three properties plus scopes, a monthly price and a currency. It is **not** a `plans`
row: tiers are orthogonal to a business's page plan, and no `plans` column holds calls, rates or fields.
`fee_schedule.plan_id` has no foreign key, so an `api_plans.id` is the `planId` the overage is priced for. The
table ships **empty** (the `ad_packages` precedent): "Base / Enhanced / Premium" is §39's "e.g.", and the three
exist only as the contract test's fixtures. `draft → active ⇄ retired`; retiring stops new choices and keeps
every application already on the tier working.

### 3. `api.access` is asked, never spent

§29 sells `api.access` as a business `quota` cell. `@Requires` would consume a unit per request, turning the cell
into "applications created". So it is asked **service-side with `consume: false`** of the listing owner's
`business` plan (P80/P81's shape through `SERVICE_PROVIDERS`), at every write that creates an application or a
credential, and — cached for a minute (PDD §20's entitlement staleness bound) — on **every call**, because a plan
can lapse while a key sits in somebody's server. Revoking, renaming and reading are never gated. What the cell's
number means is q746.

### 4. Ownership and permission

An application belongs to a **business** (q747): the Leads API is a business's own inbox, and billing has a
business billing member already. The portal's routes name the new mutating `permission.developer.manage`
(module `developer`), which Owner and Administrator hold by derivation (q748). The admin console reads under the
new non-mutating `permission.api.read` (so the derived Read-only Auditor sees it) and writes under
`permission.api.manage`, audited in the write's transaction.

### 5. Credentials: shown once, stored as hashes

A key is `jk_` + 256 bits (ADR-054's recipe, lifted from `modules/restaurant` into `common/bearer-token.ts` with
`mintPrefixedSecret`), stored as SHA-256 with its first eleven characters for recognition. An OAuth client is a
public `jci_…` id and a `jcs_…` secret, stored as SHA-256 and compared in constant time. The grant is
**client credentials only** (q750): no person's consent is delegated. A token is `jat_…`, kept in Redis under its
hash for `public_api.oauth_token_ttl_seconds`, and re-checks its client row on every call, so revoking a client
ends its tokens at once. Every credential carries scopes that the tier must sell; the gateway narrows them to the
tier again on every call. A key may carry a CIDR allow-list; a non-empty list refuses an unreadable address.
`public_api.applications_max_per_business` and `…credentials_max_per_application` are counted under an advisory
lock and the application's row lock respectively.

### 6. The gateway is the whole authentication

A third-party server has no account, so every `/api/v1/public/*` route is `@Public()` to the JWT guard and
`ApiKeyGuard` authenticates it — the `KioskGuard` arrangement. In order: a live credential (401
`invalid_credential`), an active application (403 `suspended`), the key's allow-list (403
`address_not_allowed`), a version still in `api.supported_versions` (403 `version_retired`; `Deprecation: true`
when it is in `api.deprecated_versions`), `api.access` (403 `access_denied`, `details.denied` = `can()`'s step), the
route's scope (403 `scope`), then the rate limit. `@PublicApiRoute(resource)` bundles `@Public()`,
`@SkipThrottle()` (the platform's per-address bucket would cap a paid tier below its own limit whenever an
integration runs from one server), the guard, the meter and the documented responses. The token route is waived
`no-principal` in the `@Requires` sweep; the public reads are not mutations.

### 7. Rate limits: a Redis minute that fails closed

One `INCR`/`EXPIRE` window per application per minute (the OTP throttle's pattern). A fixed window admits a burst
of twice the limit across a boundary; the tier's number is a contract about a minute and one command per call
is the price. It **fails closed** — 503 rather than an unmetered free-for-all — because a call that cannot be
counted cannot be limited or billed. The answer carries `RateLimit-Limit/Remaining/Reset` and, on 429,
`Retry-After` and `details.resetsAt`.

### 8. Metering: Redis counts, PostgreSQL keeps

The ads arrangement (ADR-087): a served (2xx) call does `HINCRBY api:meter:{utcDay}:{app} {resource}` after the
handler; `api-worker` flushes dirty pairs into `api_usage_daily` minutely with `GREATEST`, so a replayed or
out-of-order flush neither lowers nor doubles a count, and a failed flush puts its pairs back. A lost Redis loses
at most one interval of unbilled calls — JEIGER's loss. A list is **one** call however many records it returns.

### 9. The monthly rollup and the overage

Hourly, each application's month is **recomputed** from every daily row (`apiUsageRollup`, property-tested) and
written over the previous computation. The overage is priced by `FEE_ENGINE` on stream `api_overage` for the
tier and the business's country, with **the overage call count as the base** (q749): a `pct` row's basis points
are ten-thousandths of a minor unit per call; a `tiered` row is a volume ladder; the engine's integer arithmetic
rounds once. The fee and the country are asked before the row lock (P60). A month **closes** at the first run
after it ends and is never written again (`WHERE status = 'open'` on the upsert), so 091b's invoice cannot move
under it; later counters stay unbilled (q753). A failure for one application leaves its month open and fails the
job so the retry and the alert see it.

### 10. Field masking, one function for the response and the document

Each resource is a `.strict()` zod record in `@jeiger/contracts` whose every field but `id` is optional. A tier's
`fields` must name catalogued fields (`ApiPlanFieldsSchema`). The served set is
`effectivePublicFields(tier, resource, ceiling)` — for Places the ceiling is `business.api_fields` (ADR-026, still
empty, so a fresh install serves listing ids only) — and `maskPublicRecord` picks it: a field a tier does not buy
is **absent, never null** (a `null` would be a false statement about the listing). `publicApiOpenApiFor(tier)`
builds the tier's OpenAPI 3.0 document from the same schemas and the same functions, served at
`GET /public/openapi.json` (the caller's tier) and `GET /developer/api-plans/:slug/openapi.json` (a tier on sale).
The contract test snapshots three fixture tiers and holds each document to exactly the keys its masked response
carries.

### 11. The records come from their owners

`BUSINESS_PUBLIC_API` (published listings; active products on published listings), `PUBLIC_EVENTS`
(`EventAccess.canView(null)`'s answer, published **and cancelled** so a synced copy learns of a cancellation,
never an unindexed kind, never the online link or the organizer) and `BUSINESS_LEADS` (the credential's **own**
business's leads, marking nothing viewed; no answers, photos or coordinates). Each is a keyset page on the
owner's table, answering the whole public record and throwing on a failed read. Filters are few (q756).

## Consequences

- Nothing is sold on a fresh install: no tier exists, `business.api_fields` is empty, and `api.access` is a plan
  cell no default plan grants. An operator creates tiers in `/admin/api/plans`, opts listing fields in, and grants
  `api.access` to a business plan.
- The main OpenAPI digest gains an `apiKey` security scheme; per-tier documents are separate and pure.
- Invoicing (a commerce `API_BILLING` port, a billing member, `past_due` suspending keys), abuse _detection_ and
  usage alerts are TASK-091b; the admin consoles TASK-091d; the portal's screens TASK-093.

## References

`apps/api/src/modules/monetization/public-api/README.md`; `packages/contracts/src/public-api.ts`; migration
`1789008200000-CreatePublicApi`; tests `test/modules/monetization/public-api/*`,
`test/contract/openapi-tiers.e2e.test.ts`, `test/integration/public-api.integration.test.ts`.
