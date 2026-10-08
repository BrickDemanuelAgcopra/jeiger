# ADR-170 — Accounts and money per white-label brand

- **Status:** Accepted
- **Date:** 2026-10-08
- **Task:** P107 · TASK-107b
- **Refs:** PRD `MON-4`, §3.2 · feature map §39 row "White-label / multi-brand deployments" ("Brand/tenant
  manager (domain, theme, feature set, **pricing, payment accounts**), **cross-brand reporting**") · PDD §5.2,
  §6, §13 · ADR-011 (tenant isolation — this decision fills its §1 row "accounts' home brand, pricing,
  payment accounts, attribution and reports") · ADR-121 (revenue attribution) · ADR-164 (the partner
  registry) · PRD §12 q1171, q1176–q1181

## Context

TASK-107a made a request a brand's (a verified host or the `x-jeiger-brand` header, behind `white_label`)
and ran it in an ambient scope that config and flags read. It left the brand **a storefront, not a
credential** (q1171): anybody can name one, so naming one must not change anything that belongs to a
person. Three things still did not know about brands:

1. **accounts** — nothing said which storefront a person belongs to, so a signed-in person's request could
   name any brand in a header and be answered as that brand;
2. **prices** — `fee_schedule` ranks partner > plan > region > global, but no flow named a brand's partner;
3. **money and reports** — `transactions` carried no brand, so "cross-brand reporting" had nothing to
   group by.

The TASK-107b line also named "the operator's payment account and rev-share". That is a fourth money flow
of its own — an accrual ledger plus a payout, the TASK-106c→106i shape — so it was split into **TASK-107i**
before any code (Pending_Tasks.md; q1181).

## Decision

### 1. An account's home brand, fixed at sign-up

`users.home_brand_id` (nullable; `NULL` is the core) is written once, by whichever path creates the account
— email registration, phone registration, a provider sign-up — from `RequestContext.brand`, which
`buildRequestContext` takes from `BrandContextMiddleware`'s verdict and **never** from a header or body.
`users_home_brand_frozen` refuses any later change, `NULL` → brand included: every binding and every
payment's brand is read from this column, and an account that could move brands could move its prices.

There is **one account per address across every brand** (the shared core, ADR-011 §1): an address
registered on one storefront is "already registered" on another (q1176).

### 2. A session is its home brand's

One pure rule, `sessionBrandAllowed(requestBrand, homeBrand)` (property-tested): while `white_label` is off
the request's brand is `undefined` and **nothing is bound** (the kill switch must not lock every brand member
out); otherwise the two must be equal — a brand's member is refused on the core and on every other brand, a
core account on every brand. It is asked in three places:

| Where                                                       | Refusal                                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `SessionService.open` — every way in, after it proved who   | `AccountNotUsableError('other_brand')` → `403 { reason: 'other_brand' }`                 |
| `SessionService.rotate` — before the token is spent         | `RefreshRejectedError('other_brand')` → the ordinary 401; nothing spent, nothing revoked |
| `JwtAuthGuard` — every request, off the row it already read | the same 401 as every other failure; on a `@Public()` route the principal is dropped     |

`other_brand` is said only after the password (or OTP, provider assertion, passkey) was proved, so it tells
nobody else that the account exists; a wrong password elsewhere is the ordinary `InvalidCredentialsError`.
A second factor finishes a login in a later request, so the pending login records the brand the password
step was asked on. An **impersonation is exempt**: the operator works from JEIGER's console, which is the
core, and an impersonated session reaches no gated route (q1177).

This is what makes the header safe: a header naming another brand cannot be combined with a session to show
a signed-in person another storefront's prices — the token is refused.

### 3. A brand's prices are its operator's `fee_schedule` rows

`FeeQuery` gains `brandId`. When the query names **no partner**, the resolver uses the operator partner of
the brand the movement goes through — the named brand (looked up in `brands`, any state, so a webhook for a
charge made before a suspension still prices it as it was sold), else the request's ambient brand (the
middleware now puts the brand's id and operator into the scope), else none. A `brandId: null` is the core
explicitly. A caller's own partner (an affiliate, a program, a network) always wins.

So a brand's price list is ordinary `fee_schedule` rows keyed `partner_id = <operator>`, written at
`/admin/fee-schedule` like any other; a stream the brand has no row for falls through to the plan, region
and global rows — the core's price. The partner rung outranks the plan rung, so a brand row applies to every
plan (q1178). The ledger then copies `partner_id` off the row as it always has, so the partner dimension
names the operator.

### 4. Whose brand a movement is

One pure rule, `movementBrandOf` (property-tested), in order:

1. the caller's own answer (`null` included);
2. the **paying account's home brand** — a person pays their own storefront's prices, and their money is
   their storefront's, even when somebody else's request set the charge off (the loser of a game a brand's
   member started; a job renewing dues);
3. the request's brand, for a movement no account pays (a guest's purchase on a storefront);
4. otherwise the core.

The ledger applies it on every write (`HOME_BRANDS`, a narrow identity port: an id in, an id out), and
`recordPriced` resolves the fee **by the same brand** it records, so a row's price and its brand cannot
disagree. A home brand that cannot be read falls back to the request's brand, logged — never a failed
record (ADR-121's rule). A reversal copies its parent's brand. `transactions.brand_id` joins the attribution
`transactions_money_immutable` freezes. `brand` is a sixth `ATTRIBUTION_DIMENSIONS` value that is never
required: `null` is the core, never a gap.

**Known seam (q1179):** the modules that resolve a fee themselves (gift checkout, tickets, settlements, dues,
ordering…) name no brand, so they price by the **request's** brand — the same as the payer's in every
self-purchase, because the session binding makes the requester's brand the payer's. Where one person's
request charges another, or a job charges without a request, such a module prices by the requester's
storefront or the core while the ledger records the payer's brand. Naming the payer's brand in those
callers is recorded, not done.

### 5. Cross-brand reporting

- JEIGER: `GET /admin/finance/revenue?dimension=brand` — one bucket per brand id (`core` for none) and
  currency, gross and net side by side as for every other dimension.
- The operator: `GET /businesses/:id/brands/:brandId/revenue?from&to` (`permission.brand.manage`, the
  ADR-011 §6 isolation through `operatedBy`) — its brand's rows only, by stream, through the commerce port
  `BRAND_REVENUE`; a window of at most 366 days (q1180). What the operator **earns** (its rev-share) is
  TASK-107i's.

## Consequences

- No `tenant_id` anywhere: two nullable columns (`users.home_brand_id`, `transactions.brand_id`), no foreign
  key onto `brands` (another module's table; brand rows are never deleted), split over two migrations
  (`AccountHomeBrand`, `TransactionBrand`) so the suites that hand-list identity's migrations — which have no
  `transactions` — can take the first alone. Eight hand-listed suites gained one or the other.
- The brand directory's snapshot carries each brand's id and operator; its cache key is `v2`, so a `v1`
  snapshot is never read back.
- `request.brand` is now **absent** while the switch is off (it was `null`): absent means "nothing
  resolved", which binds nothing; `null` means "the core", which binds core accounts.
- WebSocket gateways and the game server call `IdentityService.authenticate` without the brand middleware,
  so a socket is not bound to a storefront (q1177).
- **Proved** by `brand-accounts.integration.test.ts` against real PostgreSQL (accounts, sessions, guard,
  prices, attribution, the finance split, the operator's read, the migrations) and eleven mutations of the
  lines that decide it, each of which turned the suite red.
