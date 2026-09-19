# `feed` module

**PRD areas:** `HOME-1`, `HOME-2`, `HOME-3` (availability), `HOME-4` (gate), `HOME-7`
· **Implemented by:** P23 · TASK-023 · **Source of truth:** PDD §4, §7 · feature map §6, §40

The Pinterest-style product masonry home feed: ranking, the per-region daily shuffle, the featured
interleave, cursor pagination, the card payload, and the `/admin/feed` console.

## Status

**Complete for Phase 1**, minus the two card actions that belong to later prompts: `Gift this` is
P76's Stripe flow (the card still reports its `can()` decision, which is how the upsell renders),
and `Create Event` navigates to `POST /events/drafts` in `modules/event`, which P23 also opened.

## The shape, in one paragraph

`GET /feed/masonry` resolves the caller's region from `request.geo`, reads that region's nine
`feed.*` rules, mints or reads a daily seed in Redis (`masonry_seed:{region}:{date}`), and then —
on a cache miss — asks `modules/business` for a bounded pool of eligible products with their
ranking signals, scores them with PDD §7's formula, shuffles ties by the seed, arranges the whole
sequence so featured cards are spaced and same-business cards are never adjacent, and caches that
sequence. A page is a slice of it. The cursor is `base64(seed, lastScore, lastProductId)`, exactly
as PDD §7 point 3 writes it.

## Five things to know before changing anything

1. **The ordering is built whole, not per page.** Both spacing rules are properties of a sequence.
   Arranged per page, `masonry_featured_ratio` would become "1 in N _per page_" and the last card
   of one page would sit beside the first of the next from the same shop.
2. **The feed is per place, not per person.** The proximity anchor is rounded to one decimal
   degree (~11 km) and the same rounded value keys the cache, so an ordering can never be served
   under an anchor that did not produce it.
3. **Eligibility is re-checked at hydration.** A cached ordering is a snapshot; a product archived
   or a listing suspended must leave the feed within a request. A dropped card shortens the page —
   the cursor is the last _ordered_ position, so nothing is skipped and nothing repeats.
4. **`can()` is asked once per page.** Every card gate is a property of the caller, not the
   product. `canAll` peeks and never consumes.
5. **Nothing here is a constant.** Every number `HOME-7` names is a catalogued `feed.*` config key.
   `feed.constants.ts` holds only implementation shape — seed width, cache key prefix, TTL slack.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. **There is no entity, no store and no migration**: the
  masonry owns a ranking, not a table.
- Other modules' rows are reached through narrow ports — `PRODUCT_FEED` (`modules/business`) and
  `MEDIA_CARDS` (`modules/content`) — never through a repository and never by reading a table.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6). This module has exactly
  one mutating endpoint, `PUT /admin/feed/rules`, which is an _admin_ route and therefore carries
  `@AdminOnly()` + `@RequiresPermission('permission.feed.edit')` instead — the pair
  `test/admin-routes.e2e.test.ts` sweeps for.
- Product rules belong in the `config` table (PDD §21), never as constants here.
- **`FeedSectionRegistry` is the CMS seam.** P90 registers a provider; until then `sections` is an
  empty array and no client changes when it arrives.

## Sponsored cards (P79)

`GET /feed/masonry` asks `modules/ads`' `SPONSORED_UNITS` (injected `@Optional()`) for `home_masonry` units on
**every page, after the slice**: an advertisement depends on the viewer and on a budget, so it is never part of
the cached ordering. Units are hydrated through the same `PRODUCT_FEED` read (a product that no longer qualifies
is dropped like any other card), labelled `sponsored: true` with `ad.impressionId`, and placed by
`interleaveSponsored` — never first, spread evenly. The cursor still names the last _organic_ position.
`featured` (`HOME-1`, plan-granted, part of the ordering) and `sponsored` (sold per impression or per promotion)
are different things and a card says which.

## Deferred, by name

- **Gift** — `HOME-5`, P76. The card reports the `gift.send` decision; there is no gift flow.
- **`HOME-6`'s dashboards** — P89. P20 writes the counters this feed ranks on; nothing charts them.
- **Candidate generation is recency + featured.** An old product with enormous engagement does not
  enter a pool already full of newer ones. Irrelevant while a region's catalogue is smaller than
  `feed.max_ranked_items`; PRD §12 question 80 records when it stops being.
