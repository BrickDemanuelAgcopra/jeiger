# ADR-011 — Tenant isolation: one core, many storefronts, and the request's brand as an ambient scope

- **Status:** Accepted
- **Date:** 2026-10-07
- **Task:** P107 · TASK-107a
- **Refs:** PRD `MON-4`, §3.2 ("Fully white-label deployments at launch (tenant manager is designed for,
  delivered post-v1)") · feature map §39 row "White-label / multi-brand deployments" ("Brand/tenant manager
  (domain, theme, feature set, pricing, payment accounts), cross-brand reporting"), §40 Monetization ▸
  White-label Brands · PDD §4 (`monetization`), §5.2, §6 · `packages/contracts/src/config-scope.ts` (the
  `brand:<slug>` scope reserved since P07) · ADR-014 (central settings), ADR-015 (feature flags), ADR-164
  (the partner registry) · PRD §12 q1170–q1175

## Context

The number was reserved for this decision when P04 took ADR-012 for the design system (README). Since P07
every `config` row has carried a scope `global | region:<CC> | plan:<id> | brand:<slug>`, resolved
**brand > plan > region > global**, and 104 catalogue keys are declared brand-scoped — but nothing ever
told a request which brand it was for, flags had no brand dimension, and `can()`, fees and transactions
carried none. P107's line asks for a tenant manager "layered on flag/config `brand:` scopes", brand-aware
rendering, cross-brand reporting and an SDK licence manager; its acceptance is "tenant isolation tests;
SDK metering tests". It was split eight ways before any code (Pending_Tasks.md); this ADR is the
isolation model every part builds on, and TASK-107a's code.

No document says what a tenant **is** — a separate marketplace, or a storefront over JEIGER's. Feature
map §39's own words are "Badoo-style sub-brands or regional brands **on the same JEIGER core**".

## Decision

### 1. One core, many storefronts

A brand is a **storefront and a commercial tenant over the shared core** (PRD §12 q1170):

| Isolated per brand                                                                     | Shared by every brand                               |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| its settings — any product rule as a `brand:<slug>` row                                | the marketplace: listings, products, events, groups |
| its feature set (flags it switched off; flags targeted at it)                          | profiles and the dating pool                        |
| its domains and the requests they resolve                                              | the code, the deployables and the data stores       |
| who operates it (one `brand`-kind partner's business)                                  | JEIGER's own console and staff                      |
| _(TASK-107b)_ accounts' home brand, pricing, payment accounts, attribution and reports |                                                     |
| _(TASK-107i)_ the operator's share of JEIGER's fee and its payouts (ADR-171)           |                                                     |

There is no `tenant_id` on any table: a shared marketplace has nothing to partition, and the isolated
parts are scoped by the mechanisms that already exist (the config scope, flag targeting, the partner
registry) or by columns their own task adds (107b). A brand row's **slug is its config scope value**, so
it is frozen by a trigger and never reused (a retired brand keeps its slug, so nobody inherits its rows).

### 2. Which brand a request is for, and how every module learns it

`BrandContextMiddleware` runs on every route but the probes (`GeoContextMiddleware`'s registration).
While the `white_label` flag is off it does nothing. While it is on, `resolveRequestBrand` (pure,
property-tested) decides from two facts the directory answers:

1. the request's hostname — `request.hostname`, which honours `X-Forwarded-Host` from the one proxy
   `trust proxy` admits — among the **verified** domains of **active** brands;
2. the `x-jeiger-brand` header, which a brand's own app and its server-side renderer send, because they
   reach the API under the API's hostname.

A brand host decides; a header naming a **different** brand there is `400 brand_mismatch` (no client can
borrow a host); off a brand host a header naming an active brand decides and one naming none is
`400 unknown_brand` (answering as the core would show a brand's customers the core's prices); neither is
the core. An unreadable directory is `503 brand_unavailable` for the same reason.

The rest of the request then runs inside **`runInBrand(slug, next)`** — an `AsyncLocalStorage` scope in
`common/brand-scope.ts`. Two readers ask `currentBrand()` when their caller names no brand:

- `ConfigStore.get` — so **every** product rule a brand's request reads resolves `brand:<slug>` first,
  through the several hundred existing call sites, none of which changed;
- `FlagsService` — so step 1 of `can()` (and `/flags/evaluate`) answers for the brand.

The scope follows the request's own promise chain and nothing else: interleaved requests never see each
other's brand, and work outside a request (a BullMQ job, a stream consumer, boot) is the core unless it
names a brand explicitly. Threading a `brandId` parameter through every caller was the alternative; it
would have been hundreds of edits and one forgotten call site would silently answer as the core.

**The brand is a storefront, not a credential** (q1171): naming one shows its settings and features,
which anybody can see by visiting its site. Nothing a brand's rows unlock is a secret or an entitlement
that the plan pipeline does not separately decide. Binding a signed-in account to its home brand — so a
header cannot change a person's prices — is TASK-107b's.

The directory is **one Redis snapshot** of every active brand and verified hostname, not a key per
hostname (made-up `Host` headers cannot fill the cache), invalidated after every committed brand or
domain write and bounded by a 300 s TTL.

### 3. Domains are proved by DNS, by everyone

A hostname is stored in one normal form (lower-case ASCII, labels, no port, no address — a contracts
function and the same rule as a CHECK), claimed `pending` with a random 32-character token, and verified
only when `jeiger-verify=<token>` is published as a TXT record at `_jeiger-verify.<host>`. There is no
administrator override: the lookup is the only evidence that the brand may answer for that name, and the
directory routes requests by it. A hostname is one brand's (`UNIQUE`); removing it deletes the row and
frees the name. Re-verification, certificates and ingress routes are q1173.

### 4. Settings and the feature set are config rows

A brand has no settings table: its theme is `brand:<slug>` rows of the four `site.*` keys, written
through `ConfigStore.set` (the key's schema, `admin_audit`, cache invalidation). The operator writes only
those four (`BRAND_OPERATOR_SETTINGS`, q1172); any other rule overridden for a brand is JEIGER's, at
`/admin/config`. Its **feature set** is the new brand-scoped key `brand.disabled_features`: the catalogued
flags that are off on its storefront whatever their own state. A brand can take a feature **away**,
never add one (q1175); a brand-only feature is a flag JEIGER targets with the new `brands` dimension
(AND across dimensions, a context without a brand does not match — ADR-015's rule). An unreadable feature
set turns every flag off for that request ("every failure resolves off").

### 5. Who operates a brand

A brand names an operator **partner** of the `brand` kind (ADR-164's registry, read through the narrow
`BRAND_PARTNERS` port). It opens, and reopens, only while that partner is active. The partner's business
is the operator's dashboard: `/businesses/:id/brands/*` under the new business permission
`permission.brand.manage` (module `brand`; Owner and Administrator by derivation). JEIGER's tenant manager
is `/admin/brands`, read `permission.plan.read`, write `permission.finance.manage` (q1174).

### 6. The isolation rule for operators

Every operator route resolves its brand through `BrandsService.operatedBy(businessId, brandId)`: the
business's live partner must be the brand's operator. A brand another business operates is `not_found`,
exactly like one that does not exist, and a domain of another brand is `not_found` to this one — an id
learned elsewhere tells nothing.

## Consequences

- A fresh install has no brand and `white_label` off: every request is the core and nothing changes until
  an operator registers a brand, verifies a domain and turns the flag on.
- Every `ConfigStore.get` and flag evaluation inside a brand's request costs one more cache key (the
  brand's scope); the core's requests pay nothing.
- `brands` references `partners`, so a suite that takes the affiliates migration down per test takes
  `WhiteLabelBrands` down first and up last.
- **Tenant isolation is proved** by `brands.integration.test.ts` against real PostgreSQL: host, config,
  flag and operator isolation, sixty interleaved requests, and nine mutations of the lines that decide it
  (each turned the suite red).
- Left to later parts: accounts, pricing, payment accounts and cross-brand reporting (107b), the SDK
  licence manager (107c, 107d), the consoles (107e, 107f) and brand-aware rendering (107g, 107h).
