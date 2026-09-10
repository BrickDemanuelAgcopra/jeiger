# ADR-027 — Products: a featured limit that is an entitlement, two Cassandra tables for one log, and a roll-up that moves totals by a delta

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P20 · TASK-020
**Requirements:** `BIZ-3` · `HOME-3` and `HOME-6` (data side) ·
**Design:** PDD §5.1 `product_action_log`; PDD §5.2 `products`; PDD §7 step 4; feature map §6, §7, §40

## Context

`modules/business` shipped at P19 with nine tables and no catalogue, and its README ends "**P20 adds
`products`**". Four finished pieces of the system were waiting on the row it did not have:

- `MEDIA_OWNER_TYPES` has carried an unclaimed `product` entry since P17, which `MediaOwnerRegistry`
  answers as a 403 on every upload.
- `product.updated` is in `DOMAIN_EVENT_NAMES` with no publisher.
- `permission.product.manage` is in the RBAC catalogue with no route behind it.
- `masonry.featured.buy` is one of the eight feature keys PDD §6 spells out verbatim, and nothing
  could be featured.

Feature map §6 and §7 also name four Super Admin surfaces by description and give values for none of
them: "Product moderation, **limits**", "Like CRUD, visualization, **limits**", "Product catalog
moderation, **image policies**" and "**URL moderation**, click tracking".

## Decisions

### 1. `masonry.featured.buy` becomes a `limit` key, not a boolean

The catalogue had it as `kind: 'boolean'`. A boolean can only say "this plan may feature products",
which in practice means _unlimited_ featured products for anybody on any paid plan —
`masonry_featured_ratio` then decides whose card shows, at random, and there is no ladder to sell.
Feature map §6 sells a business "Featured placement", §7 files the catalogue under "limits" and §29
requires the matrix expressing both to be **data**. A `limit` — "a standing ceiling that is checked,
not consumed", the `groups.max`/`attendees.max` shape — is what a plan tier actually differs by.

The alternative considered was a `plan`-scoped `config` row. It was rejected because the business
module has no way to learn its owner's plan id: `EntitlementMatrixService` is deliberately not
exported, and widening that export to resolve a config scope would make step 4 of the `can()`
pipeline reachable from outside the module that owns it.

`plan-defaults.ts` seeds plans and **no** entitlement cells (deliberately, ADR-021), so the change
moves no data.

### 2. Featuring and un-featuring are two routes

`PUT …/featured` carries `@RequiresPermission('permission.product.manage')` **and**
`@Requires('masonry.featured.buy')`. `DELETE …/featured` carries only the permission.

A single `PATCH { featured }` behind `@Requires` could not release a placement: the guard would
refuse the very request that removes the thing it guards, so a business whose plan lapsed — or whose
placement a Trust & Safety action revoked — would be stuck in a pool it no longer pays for.

The **ceiling** comes from `@Entitlement()`, the decision `RequiresGuard` already resolved, so
nothing resolves the capability twice. The count is taken **inside** the transaction that sets the
flag; outside it, two concurrent requests both read "one below the limit".

### 3. The card-action log is two Cassandra tables, and the second is not a convenience

PDD §5.1 names `product_action_log`; this ships it as
`((product_id, day), ts, action_id)` **plus** `product_actions_by_user` on `((user_id), ts,
action_id)`, written together in one unlogged batch.

Cassandra deletes only by primary key, and the log's key is the _product_. Without the second table
there is no way to find one person's rows at all, so `AUTH-6` erasure would leave every one of them
— which is exactly the failure CLAUDE.md names ("a module … whose rows survive an erasure,
silently"). The second table is therefore a **compliance requirement**, not a query optimisation,
and it also serves the `AUTH-6` export and P22's "products you liked".

The day is in the _partition_ key rather than the clustering key so a product on the front page of
the feed cannot grow an unbounded partition — and because a day is exactly the unit the roll-up
recomputes.

The batch is unlogged: atomicity across the two partitions would cost a coordinator round trip on
the hottest path in the system, and the failure it prevents is a like counted but not attributed —
a miscount in an engagement metric, not a lost payment.

### 4. The counters are two Postgres tables, and the roll-up moves totals by a **delta**

`product_stats_daily` holds one row per `(product, day)`, **recomputed** from the Cassandra partition
and overwritten; `product_stats` holds the totals and moves by the difference between that row's old
and new values, in the same `UPDATE … FROM`.

That is what makes the job idempotent, and idempotency is not optional: `standardJobOptions` gives
every job five attempts and BullMQ redelivers a job whose worker died mid-run. A single totals table
incremented by "the counts I just read" would double a product's likes the first time a pod was
rescheduled, and nothing would ever notice — there is no second source to check it against.

The totals row is created by a **separate statement** first. Every CTE in one statement reads the
same snapshot, so a `product_stats` row inserted in a CTE is invisible to an `UPDATE` in that
statement, and the very first roll-up of every product would update nothing at all.

### 5. The debounce is a BullMQ job id, not a timer

`QueueService.add('product-stats', …, {idempotencyKey: 'product-stats:<id>:<day>', delay: 60s})`.
BullMQ refuses a second job with an existing id, so a burst of a thousand likes on one product
enqueues **one** roll-up: the first action schedules it, the rest are no-ops, and it runs when the
window closes. No in-process state, and it behaves identically across every replica — which an
in-memory debounce would not.

Sixty seconds is an _operational_ constant rather than a `config` row, for the reason
`DUPLICATE_CANDIDATE_LIMIT` is one: the debounce is a property of this implementation, and P21 may
fold the roll-up into the indexer, at which point a key an operator had tuned would govern nothing.

### 6. Recording an action is not performing it

`POST /products/:id/actions` writes the log and schedules the roll-up. The **effects** belong to the
modules that own them: a wishlist is a P22 collection, a rating is a P22 review, `create_event` is
P23's pre-filled draft, and `gift` is P76's Stripe flow. `gift` is refused **by name** rather than
logged, because a counter for a gift nobody can pay for is a number that means nothing.

Nothing here carries a `@Requires()`. Liking or sharing is not a capability anybody sells, and a
`@Requires` with no entitlement behind it reads as enforcement while enforcing nothing — the
argument the submission routes already record. What applies is the default throttle bucket and
`product.likes_per_user_per_day`, which **fails closed** on an unreachable Redis, as `QuotaService`
does.

`create_event` will gain a gate where the event is actually created (`POST /events/drafts`, P23).
Gating the _tap_ would hide the upsell that a `plan` denial exists to show.

### 7. No rating aggregate, and no like toggle

`product_stats.rates` counts how many times somebody rated a product, because `HOME-6` asks for
"ratings … per product … over time". The **average** a card renders is a review aggregate and belongs
to P22, which owns the "hidden below threshold" rule; two averages computed in two places would
eventually disagree in public.

Feature map §6 says "Like CRUD", which implies a like can be taken back, while PDD §7 step 4
describes card actions as writes to an append-only log. P20 ships the log; the durable "has this
person liked this" is a P22 collection. Recorded as PRD §12 question 58.

### 8. Three empty-or-postured defaults, and four working ones

`product.review_required` is a **posture** with a default of `false`, the
`moderation.media_review_required` argument: P20 ships no automated product detectors, and holding
every price edit for a human would make the dashboard unusable rather than safe.

`product.url_policy` ships `{allowedSchemes: ['https'], blockedHosts: []}`. The scheme is a security
decision this repository is entitled to make — an `http` product link on a public card is a
downgrade and a `javascript:` one is an attack. _Which hosts_ are unwelcome is an editorial decision
no document has made, so the list ships empty: the gate is real, the list is an administrator's, the
`business.highlight_keys` arrangement.

The other four — `product.max_per_business`, `product.max_tags` and the two lengths — are working
defaults in the sense `catalog.max_categories_per_business` already is. PRD §12 question 59.

`isProductUrlAllowed` parses with `URL` rather than matching a pattern, so the host compared against
the block-list is the host a browser would navigate to, and a blocked host blocks its subdomains on a
label boundary.

### 9. "Image policies" is already `config`, so the admin surface is the queue

Feature map §6 puts "image policies" beside product moderation. Those policies are
`media.max_images_per_entity`, `upload.allowed_image_mime_types`, `upload.max_image_bytes`,
`upload.max_image_pixels` and `moderation.media_review_required` — all `config` rows an
administrator already edits through `/admin/config`. A second editor under `/admin/products` would
be the same settings in two places, disagreeing eventually. What needed building was the queue.

### 10. No new permission key

Feature map §40 files Products under the **Businesses** console. `/admin/products` therefore reuses
`permission.business.read` (queue reads, non-mutating, so the Read-only Auditor holds it by
derivation) and `permission.business.verify` (decisions). Both descriptions widened to name products.
A second key would be a second role nobody named — the argument `permission.business.verify` already
records about the claim and duplicate queues.

## Consequences

- **`BusinessModule` becomes `BusinessModule.forRoot({processors})`.** `api-core` enqueues,
  `api-worker` drains. `BullModule.registerQueue` is what makes a `@Processor()` an actual worker;
  without it the class is instantiated, drains nothing, and no error says so.
- **`products.price_minor` is `bigint`, not `integer`.** A currency with no minor unit (JPY, KRW)
  puts the whole price in it, and an `int4` ceiling near 21 million yen is a limit nobody chose.
  `node-postgres` returns `int8` as a string; `ProductStore.toMinor` is the one place it becomes a
  number and it **throws** rather than rounding outside the safe range.
- **`NOT featured OR status = 'active'` is a database CHECK.** Paid placement cannot point at a
  404, whichever code path put it there.
- **A product slug is unique within its business, not platform-wide.** Two shops may both sell a
  house blend, and a platform-wide index would make the second shop's name a race.
- **Deleting a business deletes its products** (`ON DELETE CASCADE`), unlike the listing's own
  erasure rule. `AUTH-6` never reaches here: it _unclaims_ a listing, and the products stay with the
  listing, because they are the business's rather than the erased person's.
- **`MediaLookupPort` gains a third method.** `mediaIdsFor(ownerType, ownerId)` is how a product
  proves an image id belongs to it — the guard `photo_prompt_answers` already has, generalised.
  Added beside `profileMediaIds` rather than replacing it, because that one takes a _user_ id and
  cannot be pointed at another owner type by mistake.
- **Retiring a product is `archived`, never a delete.** An event's Theme, a gift and a wishlist all
  point at the row.
- **The moderation posture applies to edits as well as creates.** A product approved as a coffee mug
  and then edited into something else would otherwise never be seen by the queue again.

## What later prompts inherit

| Prompt                     | What is here for it                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| P21 (`search`, `indexer`)  | `product.updated`, and `ProductSearchService` isolating the store swap to one file                  |
| P22 (collections, reviews) | `product_actions_by_user` as the "products you liked" access path; the rating _aggregate_ is theirs |
| P23 (masonry)              | `product_stats` totals for the engagement term, and `products_featured_idx` for the interleave      |
| P43 (event form)           | `GET /products/search` as `EVT-5`'s Theme picker, with `ProductSearchQuery` fixed in contracts      |
| P76 (gifts)                | the `gift` action type, catalogued and refused by name until the payment flow exists                |

## References

- `packages/contracts/src/product.ts`, `feature-keys.ts`, `config-keys.ts`, `rbac.ts`
- `apps/api/src/migrations/1789001300000-CreateProductTables.ts`,
  `apps/api/src/migrations/cql/product-action-log.ts`
- `apps/api/src/modules/business/products/` — `product.store.ts`, `product.service.ts`,
  `product-action.service.ts`, `product-stats.processor.ts`, `product-data-rights.contributor.ts`
- `packages/contracts/test/product.test.ts`, `apps/api/test/modules/business/product*.test.ts`,
  `apps/api/test/integration/products.integration.test.ts`
- PRD §12 questions 58–62 · ADR-002 (prepared CQL) · ADR-019 (the data-rights registry) ·
  ADR-021 (entitlements) · ADR-024 (moderation posture) · ADR-026 (the listing this hangs off)
