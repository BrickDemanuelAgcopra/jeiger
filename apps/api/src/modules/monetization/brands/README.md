# `monetization/brands` — white-label brands and the request's brand

**PRD areas:** `MON-4` · **Implemented by:** P107 · TASK-107a · **Source of truth:** feature map §39
"White-label / multi-brand deployments", PDD §4, §5.2, §6, ADR-011

A brand is a storefront over the shared JEIGER core, run by a `brand`-kind partner. It has its own
name, theme, feature set and domains; everything else — listings, events, profiles — is the core's.
While the `white_label` flag is on, every request is resolved to one brand (or the core) and runs in
that brand's ambient scope, so every product rule and flag it reads answers for that brand.

## Shape

| Piece                    | What it owns                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `BrandsService`          | `brands`: the registry, its machine (`draft → active ⇄ suspended → retired`), `operatedBy` (the isolation rule)  |
| `BrandDomainsService`    | `brand_domains`: claiming a hostname, verifying it by its DNS TXT challenge (`DOMAIN_TXT_RESOLVER`), removing it |
| `BrandSettingsService`   | the theme (`site.*`) and feature set (`brand.disabled_features`) as `brand:<slug>` config rows; `GET /brand`     |
| `BrandDirectory`         | one Redis snapshot of every active brand and verified hostname, invalidated after every write                    |
| `BrandContextMiddleware` | which brand a request is for; runs the rest of it inside `runInBrand` (`common/brand-scope.ts`)                  |
| `BrandsStore`            | every SQL statement                                                                                              |

Routes: `/admin/brands/*` (read `permission.plan.read`, write `permission.finance.manage`),
`/businesses/:businessId/brands/*` (`permission.brand.manage`), public `GET /brand`.

## Rules worth knowing before changing anything

- **The brand reaches other modules ambiently, never by injection.** `ConfigStore.get` and
  `FlagsService` read `currentBrand()` when their caller names no brand. Do not thread a brand id
  through services; do pass `brandId` explicitly from work outside a request (a job acting for a
  brand), which is otherwise the core.
- **A brand is a storefront, not a credential.** Naming one in `x-jeiger-brand` shows its settings and
  features, which anybody can see by visiting its site. Never gate an entitlement, a price a person is
  charged or another account's data on the request's brand alone.
- **Another business's brand is `not_found`.** Every operator route goes through `operatedBy`; a domain
  is looked up through its brand. Keep both answers identical to "there is none".
- **The slug is a config scope.** It is frozen by `brands_guard` and never reused; a retired brand
  never changes.
- **A domain is verified by DNS alone** — no administrator override.
- **Every brand or domain write calls `BrandDirectory.invalidate()` after its commit**, or a
  suspended brand keeps resolving for up to the snapshot's TTL.
- `brands` references `partners`: a suite that takes the affiliates migration down per test takes
  `WhiteLabelBrands` down first and up last.

## Accounts and money per brand (TASK-107b, ADR-170)

- **An account belongs to the brand it signed up on**, for good (`users.home_brand_id`, frozen by a
  trigger). Identity takes it from `RequestContext.brand`, which `buildRequestContext` copies from
  `request.brand` — this middleware's verdict, never a header.
- **A session is its home brand's** (`sessionBrandAllowed`): `SessionService.open` refuses
  `other_brand` after the credentials, `rotate` refuses without spending the token, and
  `JwtAuthGuard` refuses the token on any other storefront. `request.brand` is **absent** while
  `white_label` is off (binds nothing) and `null` on the core (binds core accounts) — keep the two
  apart.
- **The scope carries the brand's id and operator partner** (`currentBrandScope()`), from the
  directory snapshot (cache key `v2`). The fee resolver prices a query that names no partner by the
  operator; the ledger records `transactions.brand_id` by `movementBrandOf` and resolves the fee by
  the same brand.
- **`GET /businesses/:id/brands/:brandId/revenue`** is the operator's own revenue, read through
  commerce's `BRAND_REVENUE` port — this module never reads `transactions`.
- The operator's payment account and rev-share are TASK-107i (below).

## The operator's rev-share (TASK-107i, ADR-171)

- **The money is `commerce`'s** (`commerce/brand-rev-share/`): the accruals are decided from
  `transactions` rows by an anti-join only the ledger's owner may write, and the payouts claim them by
  line. This module supplies one fact and serves the reads.
- **`BRAND_OPERATORS`** (`brand-operators.module.ts`, `@Global()`, in `api-core` and `api-worker`): a
  brand's operator partner, whether it is active, and the business (else account) it is — one read over
  `brands` and `partners`, the `FeeStore.brandOperatorOf` precedent.
- **Routes**, over commerce's `BRAND_REV_SHARE`: `GET /businesses/:id/brands/:brandId/rev-share`
  (`permission.brand.manage`, through `operatedBy`), `GET /admin/brands/:brandId/rev-share` and
  `GET /admin/brand-payouts[/:payoutId]` (`permission.plan.read`), `POST
/admin/brand-payouts/:payoutId/retry` (`permission.finance.manage`, audited here as
  `brand.payout_retry`). The port's two refusals map to `not_found` (404) and `not_retryable` (409)
  in `brands.http.ts`.
