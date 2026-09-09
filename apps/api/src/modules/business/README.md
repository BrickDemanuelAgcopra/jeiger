# `business` module

**PRD areas:** `BIZ-1`, `BIZ-2`, `BIZ-4`, `BIZ-7`, `VER-2` (business and licence), and `CFG-2`'s
business-team half · **Implemented by:** P19 · TASK-019; **opened by P13 · TASK-013** with the team
surface · **Source of truth:** PDD §5.2 `businesses`, PDD §4, PDD §6 step 3 · Feature map §7, §8,
§30, §38, §40 · `docs/adr/ADR-026-business-listings-and-hours.md`

Listings, the hours engine, add/claim/verification, venue capability — and the team that works on one.

## The shape of it

| Folder              | What                                                                          |
| ------------------- | ----------------------------------------------------------------------------- |
| `listing/`          | `BIZ-1` — the listing, its categories, its `TAX-3` attributes, its highlights |
| `hours/`            | the storage half of the hours engine, closures, holiday templates             |
| `submissions/`      | feature map §8's seven-kind queue and the duplicate-detection engine          |
| `verification/`     | `VER-2` — business, licence and (from P42) organizer                          |
| `reports/`          | `BIZ-7` — duplicate, fraud and suggested edit                                 |
| `venue/`            | `BIZ-4` — the capability and the search an event form runs                    |
| `badges/`           | feature map §7's derived badges                                               |
| `business.store.ts` | every statement, including the PostGIS ones                                   |
| `entities/`, `dto/` | nine tables, three DTO files                                                  |

**The engine itself is not here.** `evaluateOpenState`, `scoreBusinessDuplicate`,
`validateBusinessCoordinates`, `validateAttributeValue` and `computeBusinessBadges` are pure and live
in `@jeiger/contracts` — so they can be argued with in a unit test that has no database, and so
`apps/web` and `apps/admin` apply the identical rule. This module is the storage, the config reads,
the audit and the events around them.

## The four things worth reading before changing anything

### 1. A rename is not a `PATCH`

Feature map §7 puts "Approve name changes" in the Super Admin column, so `UpdateBusinessDto` has no
`name` field and `PATCH /businesses/:businessId` cannot rename. A rename is a `name_change`
submission. Adding `name` to that DTO would be the approval step with no approval in it.

### 2. `request.categoryIds` is written here, by a **class-level** guard

PDD §6 step 3's input, which `entitlement-context.ts` has documented as P19's since P14. Nest runs
guards **global → controller → route**, and `@Requires()` attaches `RequiresGuard` at the route — so
`@WithBusinessCategoryContext()` must be declared at the class to be guaranteed to run first. Move it
to a method and every category-gated write silently stops being gated on category.

It never refuses. A listing it cannot find resolves to `[]` and an unreachable database leaves the
field absent; both deny for any key with a rule, because `evaluateCategoryEligibility` refuses an
empty path.

### 3. Venue eligibility is asked of the **registry**, never of the taxonomy tables

`TaxonomyModule` states in its own header that it deliberately does not export
`CategoryEligibilityService`. `VenueService` asks
`ModeEligibilityRegistry.eligible('venue.book', { categoryIds })` — PDD §6 step 3 itself, `@Global()`,
answering yes or no. Reaching for the taxonomy service instead would put a category branch inside
this module, which is the shape CLAUDE.md's absolute prohibitions forbid.

Both ends are enforced: the **write** by `@Requires('venue.book')` on the route, the **search** by
filtering results, because a listing flagged venue-capable before a rule was written stays flagged.

### 4. Erasure unclaims; it does not delete

`AUTH-6` over an owner nulls `owner_user_id` and `claimed_at` and deletes their submissions, reports
and verification requests. A directory entry is not the erased person's personal data, and other
people have reviewed and booked against it. `businesses_owner_fkey` is `ON DELETE SET NULL` as well,
so the row survives even if the contributor never ran. ADR-026 §9.

## What it exports, and what it registers

**Exports** `BusinessService`, `VenueService`, `HoursService` — for P20's product CRUD ("does this
listing exist, may this person edit it"), P44's booking flow ("is this a bookable venue") and P21's
indexer ("open now, at refresh time"). All three are service interfaces; no repository leaves this
folder.

**Registers**, each a provider injected by nothing that does its work in `onModuleInit`:

| Registry             | What it claims                                                            |
| -------------------- | ------------------------------------------------------------------------- |
| `MediaOwnerRegistry` | the `business` owner type, a 403 on every upload since P17                |
| `DataRightsRegistry` | `businesses`, `business_submissions`, `business_reports`, `verifications` |

The second is why `BusinessModule` is in **`api-worker.module.ts`**: a module absent from that list
is a module whose rows survive an erasure, silently.

## Gating

| Surface                                                                                                            | Gate                                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `GET /businesses/:idOrSlug`, `/…/hours`, `/businesses/venues`                                                      | `@Public()`; an unpublished listing is a **404**, not a 403                                  |
| `/businesses/:businessId/**` writes                                                                                | `@RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })`              |
| highlights, venue                                                                                                  | the same, **plus** `@Requires('highlights')` / `@Requires('venue.book')`                     |
| `POST /businesses/submissions`                                                                                     | authenticated + `@RequiresIdempotencyKey()`                                                  |
| `POST /businesses/submissions/verify`                                                                              | `@Public()` — the token _is_ the authentication                                              |
| `/admin/businesses/**`, `/admin/business-submissions/**`, `/admin/verifications/**`, `/admin/holiday-templates/**` | `@AdminOnly()` + `permission.business.read` (reads) or `permission.business.verify` (writes) |

`test/admin-routes.e2e.test.ts` sweeps the shipped router: a route that forgets either admin
decorator fails there rather than shipping.

**There is no `@Requires()` on the submission or report routes**, deliberately. Adding a business,
claiming one or reporting one is not a capability anybody sells, and a `@Requires` with no
entitlement behind it reads as enforcement while enforcing nothing. The controls that do apply are
the throttler, the idempotency key and `REPORTS_PER_USER_PER_HOUR`.

## Known and deferred

- **Nothing is seeded.** No listing, no holiday template, and no highlight vocabulary at all —
  `business.highlight_keys` and `business.api_fields` ship `[]` on purpose (ADR-026 §8). On a fresh
  platform the only legal highlight write is the empty list.
- **The response-quality badge awards nothing** until P24's business inbox measures a reply rate and
  a median reply time. Its thresholds exist; its inputs do not.
- **`business_reports.case_id` is written by P25**, which opens the Trust & Safety case. The column
  carries no foreign key because `cases` does not exist yet.
- **The venue search is Postgres.** P21 moves it to `business_index` and P44 binds a result to a
  booking; `VenueSearchQuery` is fixed in `@jeiger/contracts` so neither move changes the caller.
- **`business.api_fields` is the Places-style API placeholder** P91 fills.
- **P20 adds `products`**, and `permission.product.manage` is already catalogued for it.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: entities, store, services, controllers, DTOs.
- Other modules reach this one through an **exported service interface** or a **domain event**. They
  never import `BusinessStore` and never read these tables.
- This module reaches `ConfigStore`, `AuditService`, `RbacService`, `CategoryService`,
  `AttributeService`, `LocationService`, `ModeEligibilityRegistry`, `MediaOwnerRegistry`,
  `NotificationsService`, `DataRightsRegistry` and `EventBusPublisher` — every one an exported
  service or registry from a `@Global()` module, so it imports none of their folders.
- Every product rule is a `config` row (PDD §21), never a constant here. The exceptions are the four
  in `business.constants.ts`, each a _cost or anti-spam_ ceiling rather than a product rule — the
  same argument `THROTTLE_BUCKETS` records.
- Every admin mutation calls `AuditService.record(…, manager)` **inside its own transaction**.
