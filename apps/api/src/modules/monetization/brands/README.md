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
  charged or another account's data on the request's brand alone (TASK-107b binds accounts).
- **Another business's brand is `not_found`.** Every operator route goes through `operatedBy`; a domain
  is looked up through its brand. Keep both answers identical to "there is none".
- **The slug is a config scope.** It is frozen by `brands_guard` and never reused; a retired brand
  never changes.
- **A domain is verified by DNS alone** — no administrator override.
- **Every brand or domain write calls `BrandDirectory.invalidate()` after its commit**, or a
  suspended brand keeps resolving for up to the snapshot's TTL.
- `brands` references `partners`: a suite that takes the affiliates migration down per test takes
  `WhiteLabelBrands` down first and up last.
