# ADR-093 — Personalised search ranking, and the five cluster facts that shaped it

**Status** Accepted · 2026-09-20 · P83c · TASK-083c
**References** PRD `SRCH-4` (touching `SRCH-1`, `SRCH-3`, `SRCH-5`, `HOME-7`, `AUTH-6`) ·
PDD §4 (`search`), §5.1 OpenSearch, §11, §21 · feature map §5 row 6, §38, §40 (Discovery ▸ Ranking) ·
ADR-028 (the P21 search engine: analyzers, filters, the `search_after` cursor, the sponsored slots),
ADR-030 (the masonry ranking: five normalised terms, weights as the only lever, a scale is not a weight),
ADR-073 (`people` is maintained and never searched),
ADR-087 (`ads.weights` unset serves no auction),
ADR-092 (the hybrid blend, the inline pipeline, `fingerprintOf` carries the mode) ·
PRD §12 q67, q79, q500, q564, q571–q573

## Context

`SRCH-4` is one line — "Personalized ranking with admin-tunable weights (location, interest, date,
popularity, engagement, quality, sponsorship)" — and until P83c nothing implemented any of it.
`SearchController` said so in its header: "Ranking never reads `request.user` — personalised ranking is
`SRCH-4`/P83."

Two config keys had been catalogued since P21 as placeholders and neither was usable:

```ts
define({ key: 'ranking.weights', schema: z.record(z.string().min(1), z.number()), … })
define({ key: 'recommendation.weights', schema: z.record(z.string().min(1), z.number()), … })
```

A `z.record(string, number)` accepts `{ engagemnt: 3 }` and weighs nothing. Both are in
`CONFIG_KEYS_WITHOUT_DEFAULT`, which was and remains right: no document states a number, and PRD §12 q79
already recorded why `feed.masonry_weights` is the one weight key that _can_ ship a default — `HOME-1`
states the masonry's shipped ordering in full, and `SRCH-1` states nothing of the kind.

TASK-083 carried `QA-1`, `SRCH-2` and `SRCH-4` and was split by PRD id. `SRCH-4` then split again: an
admin-tunable ranking of `/search` and six discovery modules are two deliverables with two config keys,
two sets of routes and one acceptance criterion between them. This ADR is the ranking's; the discovery
modules are TASK-083e's and `recommendation.weights` is untouched here.

**Nothing in this decision was taken from memory.** Five properties of `function_score` and `hybrid` were
probed against the running 3.8 cluster while the shape was being chosen, and every one of them changed the
code. They are in §2.

## Decision

### 1. The ranking is a `function_score` wrapper, and the formula lives in `apps/api`

A result's score is

```
score = relevance × (1 + Σ wᵢ·tᵢ)      — when the search has words
score =             (Σ wᵢ·tᵢ)           — when it does not
```

with each `tᵢ` in `[0, 1]` and the weights from `ranking.weights`. It is built by
`applyRanking`/`buildRankingFunctions` in `modules/search/ranking/ranking-functions.ts` — pure functions
beside `query-builder.ts`, so the meaning of a set of weights is testable without a cluster.

**Multiplying rather than adding** is the other half of ADR-092 §1's argument. BM25 is unbounded and these
terms are bounded, so _adding_ them would make the weights decorative on a strong text match and decisive
on a weak one — the same mismatch that made a `knn` clause with boosts the wrong shape for the semantic
blend. A multiplier is scale-free: it says "three times as good", which means the same thing at every score.

**The arithmetic is deliberately _not_ in `@jeiger/contracts`**, and this is the one place ADR-030's
precedent does not extend. `scoreMasonryCandidate` is in contracts because `apps/api` ranks a pool it read
from Postgres and `/admin/feed/rules` previews the same arithmetic — two implementations of one formula
would make the preview a lie. Here there is only ever one implementation and it is Lucene's; a copy in the
shared package could not be applied to anything and could only ever disagree with the thing that decides
the order. What crosses the wire is the weights, the scales and the vocabulary.

### 2. Five facts about the cluster, each of which changed the code

Probed against OpenSearch 3.8, and pinned by
`test/integration/search-ranking.integration.test.ts` so a version bump that changes one fails a test
rather than a result list.

| probed                                                                             | consequence                                                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| a decay function on a document **missing** the field scores **1.0**                | every `gauss` carries a `filter` naming the field it reads                                                         |
| with **no** function matching, `function_score` falls back to a neutral **1.0**    | an always-matching `{ weight: 1 }` base, which also makes the multiplier `1 + Σ` rather than `Σ`                   |
| `field_value_factor` with `missing: 0` scores a missing field **0**                | `popularity` and `quality` need no guard — the asymmetry is OpenSearch's, not a style choice                       |
| a **filter-only** query scores **0.0**                                             | `boost_mode` is `multiply` with words and `sum` without; a constant `multiply` would order `SRCH-1`'s browse by id |
| `function_score` **cannot wrap** a `hybrid`, but **can be** one of its sub-queries | a semantic search carries the ranking on **both** sub-queries (`buildHybridBody`)                                  |

The first is the one with teeth. A product, a group and an event carry no `location`; an unguarded
proximity term would score every one of them exactly as highly as a business on the caller's doorstep — a
ranking that rewards having no address, answered happily by a cluster that is working perfectly. The guard
turns "cannot be answered" into **no contribution**, which is `MasonryCandidate.distanceKm === null`'s
posture and `EntitlementContext`'s "a dimension the context cannot answer does not match", inverted because
this is a ranking rather than a gate.

The fifth has a consequence worth knowing before anybody tunes anything: `min_max` normalisation rescales
each sub-query's scores to `[0, 1]` **per page**, so inside a hybrid search the ranking's effect depends on
the spread within the candidate set rather than on the absolute size of the multiplier. The same weights are
a stronger lever in `hybrid` mode than in `keyword` mode. That is a real difference rather than a bug, and
it is one more reason `fingerprintOf` carries the mode.

### 3. Six terms, not seven — `engagement` has nothing to weigh

`SearchRankingWeightsSchema` is `.strict()` with `location`, `interest`, `date`, `popularity`, `quality`
and `sponsorship`. Six of §5's seven have a signal in the documents the indexer writes today; **`engagement`
has none.** Nothing on `SearchDocument` counts what people _do_ with a row — the masonry feed's
`likes + wishlists + createEvents` is a `product_stats` read that never reaches the index, and a group's
discussions and an event's RSVPs are not there either.

Cataloguing it anyway would ship a lever that does nothing whatever it is set to, which is worse than a
missing one. Refusing it means an administrator who writes `engagement` is told the field does not exist.
What it would take is PRD §12 q572, written out so the next prompt does not have to rediscover it.

### 4. `ranking.weights` has no default; `ranking.scales` does

The asymmetry _is_ the shipped posture, and it is ADR-030's split restated: a **weight** says how much a
term counts and a **scale** says what counts as a full mark. With no `ranking.weights` row —
every deployment on the day it ships — `applyRanking` hands the query back untouched and a search is scored
exactly as it was before `SRCH-4`. A default weight would be an invented ordering imposed on every
deployment; a default scale cannot change a single result while its weight is zero, so `ranking.scales`
ships working values and sits inert.

Both are **`region`**-scoped, for `feed.masonry_weights`' reason: a market with fifty listings wants
proximity and recency to count for far less than one with fifty thousand. `locationScaleKm` ships at 50 —
deliberately the same number as `feed.proximity_radius_km`, because it is the same judgement about the same
markets and two answers to "how far is nearby" would be two answers to one question.

`quality` divides by `review.rating_scale_max` rather than by a literal five, so a ten-star deployment
weighs quality identically.

### 5. The `interest` term reads a contributor registry, not another module's tables

`ViewerAffinityRegistry` is `modules/search`'s **second** contributor seam, beside
`SearchDocumentRegistry` and shaped like it: the module that owns the rows registers in its own
`onModuleInit` and answers one question about one account, in **taxonomy category ids and topic ids** —
the two vocabularies a `SearchDocument` actually carries.

A registry rather than an injected port, for `EventAttendanceRegistry`'s reason: `SearchModule` runs in
`indexer` too, and the indexer has no business constructing `GroupModule`. An empty registry is a correct
answer in a process that never asks.

**A contributor that throws is left out** — `EventAttendanceRegistry`'s posture rather than
`GroupSignalRegistry`'s, and the difference is what the failure costs. A reputation computed with a source
missing is a _wrong score_ and a badge revoked on an outage. A ranking computed with a source missing is a
slightly less personal ordering of a result list that is otherwise entirely correct, and the alternative is
a directory that stops answering because one module is down.

Two contributors ship: `modules/event` (topics of the events somebody has taken part in or RSVP'd to, the
latter through the registry it already owns) and `modules/group` (topics of active memberships). A private
group's topics count as much as a public one's, and that is not a privacy decision to revisit: nothing
leaves the process — the topics become a `terms` clause that lifts _public_ documents slightly and a hash in
a cursor, and no response ever says why a result ranked where it did.

**The profile's `interests` catalogue is deliberately not a contributor.** It is a third vocabulary
(`content_catalog_items` keys) with no mapping to categories or topics, and guessing that a topic slug
equals an interest key would rank on a coincidence. `PROFILE_ATTRIBUTES.ownInterestsOf` stays what P79 made
it: the ads auction's input, matched against an advertiser's own list. PRD §12 q573.

The consequence to state plainly: **no contributor answers with categories**, so the `interest` term does
more for a group or event search than for a business one until one exists.

### 6. The cursor carries the ranking

`fingerprintOf(query, mode, ranking)`. P83b put the **mode** in it because a keyword ordering and a hybrid
ordering of one query are two orderings; the ranking is the third thing that decides an order, and the only
one that can change without anybody touching the query _or_ a setting — a reader who joins a group has
changed their own `interest` term.

`rankingSignatureOf` covers the weights, the scales, the rating ceiling and a hash of the viewer's affinity,
and is `''` where no ranking runs — so a deployment with no weights mints exactly the fingerprints it minted
before and every cursor open across the deploy still resumes. The signature goes **beside** the stringified
query rather than into it: `rest` is the caller's own parameters, and a viewer dimension folded in there
would be indistinguishable from a filter in a body somebody is debugging. The affinity is **hashed** because
a cursor is a URL parameter, and one that listed somebody's group topics would be a shareable link
disclosing what they are interested in.

### 7. Everything on the path is bounded, cached and never an error

`ViewerAffinityService` is `QueryEmbeddingService`'s sibling and has its three rules for its reasons:
cached in Redis (ten minutes — minutes rather than a day because a person can _act_ on this, and joining a
group and expecting the next search to notice is reasonable; ten is still far longer than a reading session,
so a cursor minted at the top of a scroll reproduces its signature at the bottom); raced against
`VIEWER_AFFINITY_RACE_MS` (100 ms, several times a healthy pair of indexed queries); capped at
`VIEWER_AFFINITY_MAX_TERMS` (60 per vocabulary — a query bound, so an administrator raising a product number
cannot raise it by accident); and never throwing. A slow module, an unreachable cache, an absent registry
and a logged-out visitor all mean the same thing: rank on the five terms that need no viewer.

`ranking.weights` unset is caught as `ConfigValueUnavailableError` and answered `null` — ADR-087's posture
for `ads.weights`, which has the same shape and the same reason for having no default.

### 8. What a ranking must never do

Change the result set. A `function_score` touches `_score` and nothing else, so every filter still decides
what matches, `_score` is still a sort like any other, and the `search_after` cursor still works because the
sort still ends in the id. All three are asserted against the real cluster.

And `sponsorship` weighs `featured` — paid placement, `masonry.featured.buy`, the signal `HOME-1` orders by
— and never `SRCH-5`'s editorial slots, which `SearchService` pins to the first page and labels
`sponsored: true`. Weighting a pinned result would be paying twice for one placement and would put an
advertisement on every page of a scroll.

## Consequences

- A fresh deployment ranks exactly as it did before `SRCH-4`, and turning the feature on is one config
  write with no reindex, no rebuild and no restart — unlike `search.vector`, which is a mapping (ADR-092 §3).
- `SearchContext.viewer` is now read by ranking as well as by the ads auction, and `SearchController`'s
  header no longer says otherwise. A search still never sees a profile, a like or an RSVP: only the taxonomy
  ids a contributing module chose to answer with.
- Adding a ranking signal later is a document field plus a term, and the mapping change makes it a
  **rebuild** — the `engagement` case, written down as q572 rather than left to be rediscovered.
- `interest` is weaker on business and product searches than on group and event ones until a category
  contributor exists (q573). An administrator can see that in the console only as "results did not move
  much"; the asymmetry is recorded here and in the two contributors' headers.
- Two module boundaries moved a little: `EventStore` gained `participatedEventIds` (its own table), and
  `GroupStore.membershipsOf` gained a second caller. Neither module learned anything about search beyond
  the registry's one interface.
- A weight edit invalidates every open cursor, by design. A reader mid-scroll is served page one rather
  than an old position in a new order, which is the same trade P83b made for the mode.
