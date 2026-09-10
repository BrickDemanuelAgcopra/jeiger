# ADR-030 — The masonry feed: a cached ordering, two spacing rules, and a draft that is not an event

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P23 · TASK-023
**Requirements:** `HOME-1`, `HOME-2`, `HOME-3` (availability), `HOME-4`, `HOME-7` · **Touches:** `BIZ-3`, `MED-1`, `PLAN-2`, `FLAG-1`, `CFG-1`, `AUTH-6`, `EVT-1`
**Supersedes nothing. Amends** [ADR-027](ADR-027-products-and-action-log.md) (`create_event` now has its endpoint, and the featured list has its console) and [ADR-014](ADR-014-central-settings.md) (a ranking-weights key with a default, argued below).

---

## Context

PDD §7 is one formula and four numbered points, and every input it names already
existed by the end of P22 — `products`, `businesses.geom`, `product_stats`,
`media.width`, `masonry_featured_ratio` — with nothing reading them. Three files
elsewhere in the repository were waiting on this prompt by name:

- `products.controller.ts`: _"`create_event` is the one action that will gain a
  gate, and it will gain it where the event is actually created:
  `POST /events/drafts` is P23's, behind
  `@Requires('event.create.meetup' | 'event.create.date')`."_
- `product.presenter.ts`: a product with no image _"is simply not eligible for
  the masonry, which P23 filters on"_.
- `packages/ui/src/tokens.ts`: `MASONRY_ADMIN_SURFACE = '/admin/feed/rules'`,
  with PRD §12 question 11 recording that no config key existed for the column
  ladder yet.

The decisions below are the ones where PDD §7 is silent, ambiguous, or says
something that only reconciles one way.

---

## 1. The ranking is normalised; only the weights are an administrator's

**Decision.** Each of PDD §7's five terms is mapped into `[0, 1]` before it is
weighted. `featured` is 0 or 1; `freshness` is an exponential decay with a
configurable half-life; `proximity` is linear from 1 at the viewer to 0 at a
configurable radius; `imageQuality` is the card image's width over the top rung
of `media.image_variants`; `engagement` is `log1p(sum) / log1p(pool maximum)`.

PDD §7 writes the formula in raw units:

```
score = w_featured·featured + w_fresh·recency + w_geo·proximity
      + w_quality·image_quality + w_engagement·(likes+wishlists+events)
```

Four of those have no natural scale. An age in hours, a distance in kilometres,
a pixel count and a raw event count are not comparable quantities, and weighted
as written `w_engagement` would do the work of all five on any product with more
than a handful of likes — a product with 500 likes would outrank a featured one
by two orders of magnitude whatever `w_featured` said. Normalising first is a
_reading_ of the formula rather than a change to it: for any given weights, the
ordering produced is the ordering the formula describes.

**Engagement is normalised against the pool, not a fixed reference.** No
document states what "a lot of likes" is, and a constant reference that the
platform outgrew would flatten the term to zero for everybody. A share of the
busiest product in the pool needs no such number.

---

## 2. `feed.masonry_weights` ships with a default, unlike every other ranking-weights key

**Decision.** `{featured: 1, freshness: 0, proximity: 0, imageQuality: 0,
engagement: 0}`, `region`-scoped.

ADR-014's rule — restated at the top of `config-keys.ts` — is that a value which
is a product decision has no default, and `ranking.weights`,
`recommendation.weights` and `ads.weights` are all in
`CONFIG_KEYS_WITHOUT_DEFAULT` for exactly that reason. This key is the same
_kind_ of value and it has a default anyway, so the exception needs an argument.

The argument is that one documented requirement fixes the shipped ordering and
none fixes the others. `HOME-1` states it in full: **"ordered featured → random
across businesses"**. With only the featured term weighted, a product scores 1
or 0 and the per-region daily shuffle decides everything inside each group —
which is precisely featured first, then random across businesses, with
`masonry_featured_ratio` spacing the paid placements through it. The default is
therefore a _transcription of `HOME-1`_, not an invented ranking.

The four zeros are the other half of the argument: any non-zero value for them
would be the invention the rule exists to refuse. They ship catalogued and
inert, and turning one up is one config write.

The alternative — no default, so `ConfigStore` refuses to serve the key — was
rejected because the P0 home page would then 500 on a fresh installation until
somebody wrote five numbers nobody has decided. Agreed with the user before
implementation. PRD §12 question 79.

---

## 3. The ordering is built whole and cached; a page is a slice of it

**Decision.** `MasonryService` ranks and arranges a pool of
`feed.max_ranked_items` **once** per region, proximity anchor, category and
seed, stores the resulting sequence in Redis for `feed.order_cache_seconds`, and
pages by position in it. The cursor is PDD §7 point 3 exactly —
`base64(seed, lastScore, lastProductId)`.

This is not an optimisation; it is what makes the acceptance criteria true.
`arrangeMasonry` enforces two **spacing** rules, and spacing is a property of a
sequence rather than of a page: arranged per page, "1 featured in 6" would
become "1 in 6 _per page_", and the last card of one page would happily sit
beside the first of the next from the same shop. Built whole, both rules hold
across every boundary for free.

It also removes the alternative that would otherwise be forced. Keyset
pagination over a computed score means the score must be computed **in SQL**, so
the formula would live in `modules/business` beside the tables — and the pure,
unit-testable version in `@jeiger/contracts` would be a second implementation
kept honest by a conformance test. One formula, in the module that owns the
policy, is worth a cache.

**Cost, measured.** Ranking a saturated 900-product region costs 8–13 ms over a
warm page, once per region per cache window; one ordering is about 132 bytes per
entry, so a full 1 000-item ordering is ~132 kB.
`docs/perf/masonry-baseline.md`.

**Consequence.** The feed ends at `feed.max_ranked_items` cards — fifty pages of
twenty. Beyond that `hasMore` is false. Infinite scroll to a thousand cards is
far past any session, and ranking rows the feed can never show would be work
nobody sees.

---

## 4. The featured ratio is a ceiling on rate, not a quota

**Decision.** `arrangeMasonry` walks the ranked order and _defers_ a featured
card that would land closer than `masonry_featured_ratio` to the last one. It
never promotes one and never invents a slot.

PDD §7 point 1 puts `featured` in the score and point 2 says featured products
are "interleaved at the admin-configured `masonry_featured_ratio`". Read
together these only reconcile one way: any `w_featured` large enough to mean
anything puts every featured card at the top of the ranked pool, and the ratio
is what stops the first forty cards all being paid placements.

**When both rules cannot hold, the featured one gives.** PDD §7 writes "never
adjacent from the same business" as an absolute and the interleave as a rate, so
the arrangement relaxes the rate first, and takes the highest-ranked remaining
card regardless only when the tail is one business's catalogue. Emitting a
same-business pair beats dropping cards a reader has scrolled to.

---

## 5. The feed is per place, not per person

**Decision.** The proximity anchor is the request's edge coordinates **rounded
to one decimal degree** (~11 km), and the same rounded value keys the cache.
Both derive from one expression, so an ordering can never be served under an
anchor that did not produce it.

An exact per-person anchor would make every reader's ordering unique: no cache,
a full rank per request, and a cursor that stops resolving when somebody walks
down the street. A home feed is a neighbourhood's.

**The coordinates come from the edge, never the caller.** P23 widened
`GeoContextMiddleware` to carry the latitude and longitude
`IpGeolocationService` already resolves and was discarding — the alternative was
a `LocationResolver.resolve()` per feed request, two PostGIS queries on the
platform's busiest read path for a value the edge had already supplied. They are
deliberately **not** an entitlement input: `buildEntitlementContext` and
`buildFlagContext` read the country code, and a coordinate is a ranking signal.

---

## 6. Retrieval belongs to `modules/business`; ranking belongs to `modules/feed`

**Decision.** `PRODUCT_FEED` — a narrow port, the `MEDIA_LOOKUP` shape — answers
three questions: the candidate pool with its ranking _signals_, the card rows
for a page, and the featured list. It never returns a score.

CLAUDE.md forbids `modules/feed` from reading `products`, `businesses` or
`product_stats`, and the masonry ranks all three. What the port decides is which
rows are **eligible** (`active`, on a `published` listing, with at least one
image) and which enter the pool (**the newest N, featured first**) — both
questions about rows. What the feed decides is the order, and it decides it in
pure functions.

**Stated rather than hidden:** an old product with enormous engagement does not
enter a pool already full of newer ones, whatever `w_engagement` says. On a
catalogue smaller than `feed.max_ranked_items` the pool is everything and the
question does not arise. PRD §12 question 80.

`BusinessModule` became `@Global()` to make the port reachable — not for
convenience, but because `forRoot` builds a fresh `DynamicModule` per call, so a
second `forRoot()` in an importing module would instantiate a second
`@Processor('product-stats')` and a second set of registry contributors.

---

## 7. `event_drafts` is its own table, not a half-filled `events` row

**Decision.** `POST /events/drafts` writes an `event_drafts` row in
`modules/event`, which P23 opens with that one slice. P43 converts one into an
`events` row and its `event_themes`, and stamps `converted_event_id`.

PDD §7 step 5 says the server "seeds `event_themes`", but that table is keyed by
an event that does not exist until the form is submitted, and PDD §5.2 gives
`events` fifteen columns and §8.1 a six-state machine — all P43's. A
`Draft`-state `events` row written here would be a state P43 must inherit
without having designed it, and every one of its transitions would need a clause
for "the ones the feed made".

The table lives in `modules/event` rather than `modules/feed` because it is an
event-domain row; a feed module owning it is what the module rule forbids.
`modules/feed` never touches it — a card's Create Event is a client navigating
to an HTTP endpoint.

**A tap is idempotent**, by a partial unique index on
`(created_by, from_product_id, type) WHERE converted_event_id IS NULL`. That
bounds the table by intent rather than by the feed's traffic, and the partiality
lets somebody run a second event from the same product later.

**No lifetime.** No document states how long an unconverted draft lives and no
`event.draft_*` key exists. P43 sets a retention rule alongside the one it is
making anyway. PRD §12 question 81.

---

## 8. `@Requires` gained a validated selector

**Decision.** `@Requires({ anyOf, select })` resolves one feature key from the
request. Every member of `anyOf` is validated at decoration time exactly as a
single key is; the guard still runs all six pipeline steps once and consumes
once; a selector answering outside its own `anyOf` throws rather than refusing.

`POST /events/drafts` takes `{ fromProductId, type: meetup|date }` and must gate
on `event.create.meetup` **or** `event.create.date` — different capabilities,
different plans, and for the Date one, Date Mode. A single static key cannot say
that.

The alternatives were worse. Two routes would deviate from the body PDD §7 step
5 writes and split a surface P43 inherits. Calling `can()` inside the service
would put the pipeline where CLAUDE.md's "every mutating endpoint gets
`@Requires`" — and P35's sweep — cannot see it. Agreed with the user before
implementation.

A selector answering outside `anyOf` is a **programming error**, so it throws: a
403 would tell a user they lack a capability when the truth is that nobody can
reach the handler.

---

## 9. The CMS hero and sections are a registry with no provider

**Decision.** `FeedSectionRegistry`, the `ModeEligibilityRegistry` shape. P90
registers a provider; until then the page's `sections` array is empty. A
provider that throws contributes nothing and is logged.

Feature map §6 puts "CMS hero & sections" beside the masonry rules and §36 gives
the CMS an editorial model — all P90. But `apps/web`'s home page is P29, sixty
prompts earlier, and a response with no `sections` field would mean either a
second request the client makes only once the CMS exists, or P29's home page
being rebuilt when it arrives. An always-present empty array settles the wire
contract now for two bytes.

A provider is told the **region and the resolved place, and nothing about the
viewer**: editorial bands are a place-and-language decision, and a provider that
could see the account would be a recommendation engine (P83) and would make
every reader's home page uncacheable.

---

## 10. `permission.feed.*` rather than `permission.config.*`

**Decision.** A read/write permission pair of its own, held by nobody
explicitly — the Super Admin by derivation, the Read-only Auditor by the
non-mutating derivation.

The masonry rules _are_ `config` rows, so `permission.config.edit` would reach
them. But §40 gives _Home Feed_ its own console, and `permission.config.edit` is
"set or clear a configuration override at any scope" — the whole platform. The
argument `permission.search.*` already makes, and the same evidence: a person
tuning the home page's ranking should not thereby hold the password policy.

`/admin/feed/rules` **refuses to scope a platform-wide key to a region** (a 400
rather than a `region:US` row for `feed.page_size` that resolves for one country
and confuses whoever reads the table next), and reports
`takesEffectWithinSeconds` rather than pretending a change is instant: cached
orderings expire, they are not swept, because a `SCAN` over a keyspace shared
with sessions and quotas is the operation that takes a production Redis down.

---

## 11. `buildDeepLinks` moved to `@jeiger/contracts`

**Decision.** The pure helper moved from `modules/notification/pipeline/` to
`packages/contracts/src/deep-links.ts`, with its tests.

P09 wrote it for one caller. P23 gave it a second in a different module —
`HOME-2`'s Share — and P29 will be the third. A rule about what a public link
looks like, applied in three places, is one this package owns: the argument
`isProductUrlAllowed` and `featuredSlotMatches` already make. The rendered-path
allow-list matters as much for a card as for a template: a share path is built
from a product id and concatenated onto two origins.

---

## Consequences

- The masonry serves in ~10 ms warm and ~20 ms cold on a developer machine over
  a saturated 900-product region, with the three acceptance criteria proved live
  over a whole 45-page feed. `docs/perf/masonry-baseline.md`.
- `modules/feed` owns no table, no entity and no migration, and is absent from
  `api-worker.module.ts` deliberately — it holds no row about a person.
- `modules/event` exists with one slice and a `README` recording exactly what
  P43 inherits and what it must not have to unpick.
- `BusinessModule` is `@Global()`; `ContentModule` exports a second media port;
  `GeoContextMiddleware` carries coordinates; `@Requires` takes a second form.
  All four are additive, and each is argued where it changed.
- **A defect the integration suite found and the unit suite could not.** The
  "at least one theme" constraint was first written as
  `array_length(theme_product_ids, 1) >= 1`, which is `NULL` for an empty array
  — and a `CHECK` treats `NULL` as satisfied, so it accepted every empty array
  while looking correct. `cardinality` answers `0`. The migration is unreleased,
  so it was corrected in place rather than amended by a follow-up.

## References

- PRD `HOME-1`, `HOME-2`, `HOME-3`, `HOME-4`, `HOME-7`; PRD §12 questions 11 (now
  answered), 79, 80, 81, 82, 83
- PDD §7 (all four points and the formula), §5.2 `events`/`event_themes`, §6
  (the pipeline the card actions resolve through), §21 `masonry_featured_ratio`
- Feature map §6 (the card and its Super Admin column), §40 (_Home Feed ├
  Masonry Rules ├ Featured Products_)
- [ADR-014](ADR-014-central-settings.md) (the no-default rule this amends),
  [ADR-024](ADR-024-media-pipeline-and-moderation.md) (the variant ladder
  `imageQuality` measures against),
  [ADR-027](ADR-027-products-and-action-log.md) (`masonry.featured.buy` as a
  limit, and the counters this ranks on),
  [ADR-028](ADR-028-search-indexing-and-query.md) (why discovery is the index's
  and the Theme picker is Postgres's — the masonry is neither, and §3 says why)
