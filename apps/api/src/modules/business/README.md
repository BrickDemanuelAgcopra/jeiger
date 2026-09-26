# `business` module

**PRD areas:** `BIZ-1`, `BIZ-2`, `BIZ-3`, `BIZ-4`, `BIZ-7`, `VER-2` (business and licence), the data
side of `HOME-3` and `HOME-6`, and `CFG-2`'s business-team half · **Implemented by:** P19 · TASK-019
and P20 · TASK-020; **opened by P13 · TASK-013** with the team surface · **Source of truth:**
PDD §5.2 `businesses` and `products`, PDD §4, PDD §6 step 3, PDD §7 step 4 · Feature map §6, §7, §8,
§30, §38, §40 · `docs/adr/ADR-026-business-listings-and-hours.md`,
`docs/adr/ADR-027-products-and-action-log.md`

Listings, the hours engine, add/claim/verification, venue capability, the product catalogue behind
the masonry — and the team that works on one.

## The shape of it

| Folder              | What                                                                          |
| ------------------- | ----------------------------------------------------------------------------- |
| `listing/`          | `BIZ-1` — the listing, its categories, its `TAX-3` attributes, its highlights |
| `hours/`            | the storage half of the hours engine, closures, holiday templates             |
| `submissions/`      | feature map §8's seven-kind queue and the duplicate-detection engine          |
| `verification/`     | `VER-2` — business, licence and organizer (P70: `/me/verification/organizer`) |
| `reports/`          | `BIZ-7` — duplicate, fraud and suggested edit                                 |
| `venue/`            | `BIZ-4` — the capability and the search an event form runs                    |
| `badges/`           | feature map §7's derived badges                                               |
| `products/`         | `BIZ-3` — the catalogue, `HOME-3`'s card actions, `HOME-6`'s counters         |
| `business.store.ts` | every statement, including the PostGIS ones                                   |
| `entities/`, `dto/` | twelve tables, four DTO files                                                 |

**The engine itself is not here.** `evaluateOpenState`, `scoreBusinessDuplicate`,
`validateBusinessCoordinates`, `validateAttributeValue`, `computeBusinessBadges` and
`isProductUrlAllowed` are pure and live in `@jeiger/contracts` — so they can be argued with in a unit test that has no database, and so
`apps/web` and `apps/admin` apply the identical rule. This module is the storage, the config reads,
the audit and the events around them.

## The seven things worth reading before changing anything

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

### 4. The featured ceiling is an **entitlement**, not a setting

`masonry.featured.buy` is a `limit` key, so the plan says how many products a business may feature at
once. `PUT …/products/:id/featured` carries the permission **and** `@Requires`; `DELETE` carries only
the permission, because a business whose plan lapsed must still be able to leave the pool — and a
single gated route could not, since the guard would refuse the request that removes what it guards.
The handler reads the ceiling off `@Entitlement()`, the decision the guard already made. ADR-027 §1–2.

### 5. The card-action log is **two** Cassandra tables

`product_action_log` is keyed by `(product, day)` and `product_actions_by_user` by the person. The
second is not a query optimisation: Cassandra deletes only by primary key, so without it `AUTH-6`
erasure could not find one person's rows and would leave every one of them, silently. ADR-027 §3.

### 6. The counter roll-up moves totals by a **delta**, and that is what makes it safe to retry

The job recomputes one day from the Cassandra partition, overwrites `product_stats_daily`, and moves
`product_stats` by the difference. A totals row incremented by "the counts I just read" would double
every time a worker died mid-run, and BullMQ gives every job five attempts. The debounce is the
BullMQ **job id**, not a timer, so a burst of a thousand likes enqueues one roll-up. ADR-027 §4–5.

### 7. Erasure unclaims; it does not delete

`AUTH-6` over an owner nulls `owner_user_id` and `claimed_at` and deletes their submissions, reports
and verification requests. A directory entry is not the erased person's personal data, and other
people have reviewed and booked against it. `businesses_owner_fkey` is `ON DELETE SET NULL` as well,
so the row survives even if the contributor never ran. ADR-026 §9.

## What it exports, and what it registers

**Exports** `BusinessService`, `VenueService`, `HoursService`, `ProductService` — the first three for
P44's booking flow ("is this a bookable venue") and P21's indexer ("open now, at refresh time"), and
`ProductService` for P21's `product_index` and P43's Theme picker. All four are service interfaces;
no repository leaves this folder.

**P80 adds `SERVICE_PROVIDERS`** (`service-providers/`): the facts `modules/services` needs about a
listing that takes Request-a-Quote leads — published, owner, categories, pin, country, zone — in one
batch, and nothing else. The owner of the rows answers; the services module decides.

**It is a `forRoot`.** `products/` ships a `@Processor('product-stats')`, and
`BullModule.registerQueue` is what turns a `@Processor()` provider into a running worker — without it
the class is instantiated, drains nothing, and no error says so. `api-core` takes
`{processors: false}` and enqueues; `api-worker` takes `{processors: true}` and drains.

**Registers**, each a provider injected by nothing that does its work in `onModuleInit`:

| Registry             | What it claims                                                             |
| -------------------- | -------------------------------------------------------------------------- |
| `MediaOwnerRegistry` | the `business` owner type, a 403 on every upload since P17                 |
| `MediaOwnerRegistry` | the `product` owner type, the same, claimed by P20                         |
| `DataRightsRegistry` | `businesses`, `business_submissions`, `business_reports`, `verifications`  |
| `DataRightsRegistry` | `product_action_log` and `product_actions_by_user`, as its own contributor |

The data-rights pair is why `BusinessModule` is in **`api-worker.module.ts`**: a module absent from
that list is a module whose rows survive an erasure, silently. The product contributor is separate
from the business one rather than a section of it, because the two erase different things in
different stores for different reasons — a listing is _unclaimed_, a browsing history is _deleted_.

## The public API's port (P91 · `INT-1`, `MON-3`; ADR-118)

`BUSINESS_PUBLIC_API` (`public-api/`) answers the public Places and Products APIs: published listings and
active products on published listings, whole, as keyset pages on the primary key. The tier's field mask is
`modules/monetization/public-api`'s, and `business.api_fields` is its ceiling on listing fields. It throws on a
failed read rather than answering a short page.

## Gating

| Surface                                                                                                                                  | Gate                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /businesses/:idOrSlug`, `/…/hours`, `/businesses/venues`                                                                            | `@Public()`; an unpublished listing is a **404**, not a 403                                   |
| `/businesses/:businessId/**` writes                                                                                                      | `@RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })`               |
| highlights, venue                                                                                                                        | the same, **plus** `@Requires('highlights')` / `@Requires('venue.book')`                      |
| `POST /businesses/submissions`                                                                                                           | authenticated + `@RequiresIdempotencyKey()`                                                   |
| `POST /businesses/submissions/verify`                                                                                                    | `@Public()` — the token _is_ the authentication                                               |
| `GET /products/search`, `GET /products/:id`, `/…/stats`                                                                                  | `@Public()`; a product that is not live — or whose listing is not published — is a **404**    |
| `POST /products/:id/actions`                                                                                                             | authenticated; no `@Requires()` (see below), plus `product.likes_per_user_per_day`            |
| `/businesses/:businessId/products/**`                                                                                                    | `@RequiresPermission('permission.product.manage', { scopeParam: 'businessId' })`              |
| `PUT …/products/:id/featured`                                                                                                            | the same, **plus** `@Requires('masonry.featured.buy')`; the `DELETE` deliberately has neither |
| `/admin/businesses/**`, `/admin/business-submissions/**`, `/admin/verifications/**`, `/admin/holiday-templates/**`, `/admin/products/**` | `@AdminOnly()` + `permission.business.read` (reads) or `permission.business.verify` (writes)  |

`test/admin-routes.e2e.test.ts` sweeps the shipped router: a route that forgets either admin
decorator fails there rather than shipping.

**There is no `@Requires()` on the submission, report or card-action routes**, deliberately. Adding a
business, claiming one, reporting one, or liking a product is not a capability anybody sells, and a
`@Requires` with no entitlement behind it reads as enforcement while enforcing nothing. The controls
that do apply are the throttler, the idempotency key, `REPORTS_PER_USER_PER_HOUR` and
`product.likes_per_user_per_day`. `create_event` gains its gate where the event is actually created
(`POST /events/drafts`, P23) — gating the _tap_ would hide the upsell a `plan` denial exists to show.

## Known and deferred

- **Nothing is seeded.** No listing, no holiday template, and no highlight vocabulary at all —
  `business.highlight_keys` and `business.api_fields` ship `[]` on purpose (ADR-026 §8). On a fresh
  platform the only legal highlight write is the empty list.
- **The response-quality badge awards nothing** until P24's business inbox measures a reply rate and
  a median reply time. Its thresholds exist; its inputs do not.
- **`business_reports.case_id` is written by P25**, which opens the Trust & Safety case. The column
  carries no foreign key because `cases` does not exist yet.
- **The venue search runs on `business_index`** (P44, `VENUE_INDEX`), hydrated from PostgreSQL and
  falling back to the PostgreSQL query when the index cannot answer; with `startsAt` each result
  carries an availability hint whose occupancy comes from `VENUE_OCCUPANCY` (restaurant). ADR-052.
- **`business.api_fields` is the Places-style API placeholder** P91 fills.
- **A card action is recorded, not performed.** A wishlist is a P22 collection, a rating is a P22
  review, `create_event` is P23's pre-filled draft, and `gift` is P76's payment flow — refused here
  by name until then, because a counter for a gift nobody can pay for is a number that means nothing.
- **The product _rating average_ is P22's.** `product_stats.rates` counts how many times somebody
  rated a product, which is what `HOME-6` asks for; the average a card renders is a review aggregate
  and belongs to `REV-1`, which owns the "hidden below threshold" rule. PRD §12 question 62.
- **A Like is an event, not a toggle**, pending PRD §12 question 58.
- **The product Theme search is Postgres.** P21 moves it to `product_index`; `ProductSearchQuery` is
  fixed in `@jeiger/contracts` so neither the caller nor the response shape changes.
- **`product.url_policy` blocks no host**, for the reason `business.highlight_keys` selects none.
- **"Image policies" is `/admin/config`, not `/admin/products`.** They are the `media.*` and
  `upload.*` rows an administrator already edits; a second editor would be the same settings in two
  places. ADR-027 §9.

## The page (`PAGE-1`, P82 · TASK-082a and TASK-082b; ADR-090)

> **The owner's reads live under `page/`.** `GET /businesses/:businessId/page/posts` and
> `…/page/portfolio` (and `…/page/portfolio/rules`) are not under `posts`/`portfolio`, because
> `BusinessesController` is registered first and its `@Public()` `:idOrSlug` routes shadow anything of
> the same shape — Nest matches in declaration order and does not fall through. Adding a read here means
> checking `test/route-shadowing.e2e.test.ts` will still pass (PRD §12 q550).
>
> **A post is gated by the `business_posts` flag, asked in the service.** The routes carry no
> `@Requires()`, so nothing else asks it: `BusinessPostService.flagOn` does, on the three writes and on
> the public read. A flag with an empty `gates` list has no guard to run it (q553).

`page/`, `posts/` and `portfolio/` are §25: what a business buys for its page, what it publishes on
it, and the work it shows.

- **An upgrade is a rendering decision.** `PageUpgradesService` asks
  `can('branding'|'highlights'|'portfolio')` on the **owner's** plan — `audience: 'business'` named
  explicitly, `consume: false`, a throw anywhere being a denial — and `BusinessesController.project()`
  renders `logoMediaId`, `cta` and `slideshowMediaIds` only while `branding` holds. The columns are
  never cleared by a lapse, so buying the plan again brings the logo back.
- **A custom CTA is a label over `BUSINESS_ACTIONS`**, never a URL (PRD §12 q503). A CTA naming an
  action this listing cannot offer is accepted and does not render — the listing may gain the phone
  number tomorrow.
- **Publication and review are two columns.** `status` is where a post is in its life;
  `review_status` is what a moderator said. `business.post_review_mode` ships `auto` (q547).
- **One `settle`, two job names.** Both delayed jobs and the sweep call it, applying publish then
  expiry under one lock, and the claim is one conditional `UPDATE … RETURNING` in a CTE — so a
  redelivered job cannot announce twice. **The job key carries the instant**, because BullMQ silently
  ignores an `add` whose `jobId` exists and a reschedule would otherwise be a no-op with no error.
- **`BusinessPostJobsModule` is imported by `api-worker` alone and imports nothing.** This module is
  `@Global()` and exports the two services it needs; importing `forRoot(...)` there would key a second
  dynamic module on different metadata and build this graph twice (P64).
- **There is no business-facing report queue.** P50's "second reader" is the organizer; here the
  author _is_ the business. Reports go to Trust & Safety and this module keeps only
  `BusinessPageEnforcementListener`.
- **Reach is `FOLLOWER_AUDIENCE`** — a keyset read port on `modules/social`, one trigger per page, and
  push and inbox only until PRD §12 q247 lets the engine resolve an account's address.

## The AI digest (P84b · `AI-1`, `BIZ-6`; ADR-097)

`business_ai_digests` holds §33's "business summaries, review highlights & insights, Popular
Offerings" and §9's result-card "AI snippet" — **one** model call per listing producing all three.

- **A job writes it; a read renders it.** Computing on a page view would be a per-page-view vendor
  bill nobody decided (P81a's rule), and indexing it would mean a mapping change, a rebuild, and a
  summary stale between the job and the indexer. `BUSINESS_DIGESTS` answers a **page** of cards in
  one batched read and applies its own gates, so `modules/search` cannot render a summary the kill
  switch was supposed to have taken down.
- **One call, three readings.** Three calls would cost three times as much for the same grounding
  and could **disagree** on one page — a summary about tacos beside a Popular Offerings list of
  pizzas. The three parts still fail independently.
- **Nothing it names is invented.** An offering is a tag picked from this listing's own products and
  keeps `products.name`; a highlight cites the review it came from; a summary citing nothing supplied
  is refused. On a public card an invented dish reads exactly like a real one.
- **Both gates are asked twice**, at the write and at the read. P83a's rule protects _people's_
  words; a paragraph a model wrote is exactly what an operator turning AI off means to stop seeing.
  The row is not deleted by the switch — a digest is deleted only when moderation drops its listing
  below `business.ai_digest_refresh.minReviews`, because the text outlives its sources.
- **The prompt carries no `feature_key`.** A nightly job has no account, so a key would refuse every
  rebuild at `can()`'s `plan` step (q543). `ai_prompts.daily_limit`, the flag, `minIntervalHours` and
  the sweep's ceiling are what bound the spend.
- **The sweep is not optional.** `review.created` fires only on a person's _first_ review of an
  entity, so an edit, a deletion and a moderator's removal reach a digest no other way. It takes the
  oldest digests first and reads **this module's table only** — the counts come back from
  `REVIEW_AGGREGATE_LOOKUP` a page at a time. Review _text_ comes from `REVIEW_EXCERPTS`, a second
  narrow port on content that carries no author in any form and **throws** on an unreadable store.
- **`BusinessDigestJobsModule` is imported by `api-worker` alone and imports nothing** — the
  `BusinessPostJobsModule` arrangement, plus one more reason: every job here waits on a vendor, which
  is why `business-digest` is its own queue.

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
