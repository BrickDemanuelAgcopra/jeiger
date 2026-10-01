# `monetization/public-api`

**PRD areas:** `INT-1` (public API, developer console), `MON-3` (Places-style API tiers), `MON-1` (`api_overage`),
`NET-1` (a Pro Network's "API") · **Implemented by:** P91 · TASK-091a, TASK-091b; P100h · TASK-100h · **Source of
truth:** PDD §4 (`monetization`: "API metering"), §14, §18 · feature map §36 row 2, §39, §7, §27 row 2 · ADR-118,
ADR-119, ADR-138

The public API: tiers, applications, credentials, the gateway, metering, the monthly rollup — and (091b)
invoicing, `past_due`, abuse detection and usage alerts.

## Status

**The API is complete for 091a.** Nothing is sold on a fresh install: `api_plans` is empty,
`business.api_fields` is empty (Places serve ids only), and `api.access` is a plan cell no default plan grants.
091b invoices closed months (nothing is charged without a tier price or a priced overage), scans for abuse only
once `public_api.abuse_thresholds` is set, and alerts only billing members who exist. The provider registry and
outbound webhooks are TASK-091c, the Integrations and API Plans consoles TASK-091d, the developer portal's
screens TASK-093.

## The shape

| Piece        | Where                                                | What                                                                                               |
| ------------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Tiers        | `plans/api-plan.service.ts`                          | the plan builder: draft → active ⇄ retired, audited; fields checked against the catalogue          |
| Access       | `access/api-access.service.ts`                       | `can('api.access', {consume:false})` of the owner's business plan; cached a minute                 |
| Applications | `applications/application.service.ts`                | a business's integrations, on a tier on sale and a served version; capped; suspended by an admin   |
| Credentials  | `credentials/credential.service.ts`                  | keys and OAuth clients: shown once, SHA-256 stored, scopes bounded by the tier, capped             |
| Tokens       | `gateway/oauth-token.service.ts`                     | client credentials → an opaque token in Redis under its hash; dies with its client                 |
| Gateway      | `gateway/api-key.guard.ts`, `api-caller.resolver.ts` | `@PublicApiRoute(resource)`: who, suspended?, CIDRs, version, access, scope, rate                  |
| Rate limit   | `gateway/rate-limiter.service.ts`                    | one Redis minute per application; fails closed                                                     |
| Meter        | `usage/meter.service.ts`                             | `HINCRBY` per served call; the flush copies with `GREATEST`                                        |
| Rollup       | `usage/usage-rollup.service.ts`                      | recompute each month hourly, price overage via `FEE_ENGINE` `api_overage`, close ended months      |
| Resources    | `resources/public-resources.service.ts`              | the owners' ports, masked to the tier (`maskPublicRecord`)                                         |
| Jobs         | `public-api-jobs.module.ts`                          | `public-api` queue, `api-worker` only: flush, rollup, billing, abuse scan                          |
| Invoices     | `billing/api-invoice.service.ts`                     | 091b: raise per closed month, claim + charge via `API_BILLING`, reconcile, `past_due`, pay by hand |
| Payer        | `billing/api-billing-account.service.ts`             | 091b: the business's billing member (`permission.billing.manage`)                                  |
| Detectors    | `abuse/api-abuse-scan.service.ts`                    | 091b: burst/scrape over `api_usage_signals_daily`, recorded once, filed via `TRUST_DETECTIONS`     |
| Alerts       | `usage/usage-alert.service.ts`                       | 091b: `public_api.usage_alert_percents` of the allowance, once per month, after the rollup         |
| Owners       | `public-api.owner.ts`                                | 100h: a business or a Pro Network; the only code that reads the `business_id`/`network_id` pair    |

## Things to know before changing anything

1. **A field a tier does not buy is absent, never `null`.** `maskPublicRecord` and `publicApiOpenApiFor` are one
   pair in `@jeiger/contracts`; the contract test holds each tier's document to the keys its response carries.
   Change a record schema there, and regenerate the snapshots with `UPDATE_OPENAPI_SNAPSHOT=1`.
2. **Nothing here reads another module's table.** Places and products come from `BUSINESS_PUBLIC_API`, events
   from `PUBLIC_EVENTS`, leads from `BUSINESS_LEADS` (always the credential's own business), a business's owner,
   country and categories from `SERVICE_PROVIDERS`. Nothing outside this folder reads `api_*`.
3. **Redis is the counting truth, PostgreSQL the billing truth.** The limiter and the token store fail
   **closed**; the meter never fails a call it is counting. A lost Redis loses at most one flush of unbilled calls.
4. **A month is recomputed, never incremented, and frozen once it ends.** `writeMonth` never touches a closed row;
   TASK-091b invoices closed months.
5. **The overage base is a call count** (q749): a `pct` row's basis points are ten-thousandths of a minor unit per
   call. An empty `fee_schedule` prices it at zero and the month records `fee_schedule_id: null`.
6. **An invoice fixes its terms when it is raised** (tier price, overage, payer) and is one per `(application,
month)`; an attempt is **claimed** by one conditional update before commerce is asked, and the run reconciles
   pending charges from the ledger — `api.payment.updated` is best-effort (ADR-119 §3).
7. **`billing_status` is not `status`.** Paying an invoice never lifts an administrator's suspension, and every
   standing change takes the application's billing advisory lock.
8. **The detectors decide nothing.** `abuse/` may not reach a suspension, a revocation or an enforcement (a grep
   test says so); thresholds ship unset and the scan reads nothing until one is set.
9. **Stores are plain SQL, no entities** — every table has a composite or natural key a `@PrimaryColumn` would guess
   at (q681).
10. **An owner is a business or a network, never both** (P100h, ADR-138). Applications, billing accounts, invoices and
    detections carry both ids with exactly one set (a CHECK each); services take an `ApiOwner` and stores match
    `business_id = $1 OR network_id = $2` with one null. A network's `api.access` is its founder's organizer plan,
    its keys never hold `leads:read` (`apiScopesForOwner`, at the write, the gateway and the resource), and its
    abuse findings are recorded but not filed (no `network` case entity, q923).

## Boundary rules

- `/api/v1/public/*` is `@Public()` + `ApiKeyGuard` + `@SkipThrottle()` (the tier's limiter replaces the
  platform's per-address bucket); reads only. `POST /public/oauth/token` is `@Public()`, `AuthThrottle`, waived
  `no-principal`.
- `/businesses/:businessId/developer/*` names `permission.developer.manage` at the business and carries no
  `@Requires()`; the service asks `api.access` at every write that creates something.
- P100h: `/networks/:networkId/developer/*` is the same surface for a Pro Network, every route (billing included)
  under `permission.network.manage` at the network; no `@Requires()`.
- `/admin/api/*` is `@AdminOnly()`; reads `permission.api.read`, writes `permission.api.manage`, audited in their
  transaction.
- `AUTH-6`: `PublicApiDataModule` (both roots) detaches a person from what they created or revoked and keeps the rows;
  since 091b it also stops an erased person being anybody's billing member and detaches them from past invoices.
- 091b: `GET /businesses/:id/developer/billing` reads under `permission.developer.manage`; `PUT` it, the invoice
  list and `POST …/invoices/:id/pay` (idempotency key) under `permission.billing.manage`. `/admin/api/invoices`
  and `/admin/api/detections` read under `permission.api.read`. Money leaves only through `API_BILLING`.
