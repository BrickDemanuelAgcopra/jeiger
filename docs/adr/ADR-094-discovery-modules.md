# ADR-094 — The discovery shelves, and a relation this platform cannot compute

**Status** Accepted · 2026-09-20 · P83e · TASK-083e
**References** PRD `SRCH-4` (touching `SRCH-1`, `SRCH-2`, `SRCH-5`, `HOME-1`, `AUTH-6`) ·
PDD §4 (`search`), §11, §16, §21 · feature map §5 row 6, §38, §40 (Discovery ▸ Recommendations) ·
ADR-028 (the P21 search engine), ADR-030 (the masonry ranking: weights are the only lever, a scale is
not a weight, `HOME-1`'s shipped ordering is a requirement read literally),
ADR-073 (a stated lever with no stated value ships inert; `people` is maintained and never searched),
ADR-076 §9 (Discover's seeded daily draw), ADR-092 (the hybrid blend), ADR-093 (the ranking wrapper and
its five cluster facts) ·
PRD §12 q67, q79, q391, q569, q571–q573, q574–q579

## Context

Feature map §5 row 6 is one row and it names eight things:

> Personalized results, Recommended, Hot & New, Popular, "People also search for", suggested
> events/groups/interests, "Near you" · **Consumer:** Browse · **Super Admin:** Ranking/recommendation
> models & weights (location, interest, date, popularity, engagement, quality, sponsorship)

P83c built the first of them — "Personalized results" is `/search` under `ranking.weights` — and split the
rest out as TASK-083e. **That row is the entire specification.** `SRCH-4` is one P1 line in the PRD and
does not mention the shelves; PDD §11 did not mention them either; §4's `search` row does not list
recommendation among the module's responsibilities. No document says what "Hot & New" means numerically,
what "Popular" counts, what radius "Near you" uses, what "Recommended" draws from, or what route any of it
is served on.

`recommendation.weights` had been catalogued since P21 as `z.record(z.string(), z.number())` — a
placeholder that accepts `{ engagemnt: 3 }` and weighs nothing, exactly as `ranking.weights` was before
P83c — with no PDD §21 entry at all.

So this decision is mostly about **what not to invent**, and two of its questions were put to the user
before any code was written because both change what gets built and one of them is a privacy trade.

## Decision

### 1. Eight names, three shapes, three routes

Six of the row's names answer **result cards** and are shelves: `recommended`, `hot_and_new`, `popular`,
`near_you`, `suggested_events`, `suggested_groups`. "Suggested interests" answers **taxonomy topics** and
"People also search for" answers **phrases**. Those are three different types, so they are three routes —
`GET /discovery`, `GET /discovery/interests`, `GET /discovery/related` — rather than one polymorphic
`/discovery/:module` that would make a client parse a union to find out what it had asked for.

All three are `@Public()` and none carries `@Requires()`: §29's matrix sells no tier of any of it, so a
feature key would refuse every account at `can()`'s `plan` step rather than gate anything (P83a's rule).
No waiver is filed either, because `requires-sweep.e2e.test.ts` sweeps **mutating** routes only.

Every route on the path is a literal, so P54's ordering trap does not arise.

### 2. A shelf is a **pool** and an **order**, and they are different things

This is the whole design.

The **pool** is a filter and it is what the shelf's name promises. The **order** is
`recommendation.weights`, applied inside the pool.

| shelf              | pool                                                         |
| ------------------ | ------------------------------------------------------------ |
| `recommended`      | what this viewer has shown affinity for (everything if none) |
| `hot_and_new`      | created inside `ranking.scales.recencyScaleDays`             |
| `popular`          | `reviewCount` **or** `memberCount` ≥ `popularityReference`   |
| `near_you`         | within `locationScaleKm` of the caller                       |
| `suggested_events` | starting between now and `upcomingScaleDays`                 |
| `suggested_groups` | groups, narrowed by affinity where there is any              |

Keeping them apart is what stops an administrator accidentally renaming a shelf. Turn `popularity` up to
100 and Hot & New is **still only new things**, because Hot & New is not a sort — it is a filter. The
integration suite asserts exactly that against the cluster.

**The alternative was considered and rejected with the user.** Each shelf could pin its own term at weight
one and let the administrator's weights add to it — `date: 1` for Hot & New, `popularity: 1` for Popular.
That reads better on an untouched deployment, and it loses the guarantee the moment anybody tunes anything:
a large `popularity` weight silently reorders Hot & New by popularity, and the shelf's name becomes a lie
that nothing reports.

### 3. With no weights, a shelf is its pool in a seeded daily shuffle

`recommendation.weights` stays in `CONFIG_KEYS_WITHOUT_DEFAULT`, for `ranking.weights`' argument (q571) and
q79's rule: `feed.masonry_weights` is the one weight key that may ship numbers, because `HOME-1` states the
masonry's shipped ordering in full. Nothing states a shelf's.

But "no weights" cannot mean "no ordering clause". A wordless, filter-only query scores every hit exactly
`0.0` — ADR-093's fourth cluster fact — so a shelf with no `_score` at all comes back in **document-id
order**, which is neither a selection nor a shuffle and looks like neither. The integration suite
demonstrates that unguarded, rather than asserting only the fix.

So when nothing is weighted, `_score` is a `random_score` seeded by `discoverySeedOf(shelf, region, day)`
over the document id. That is `HOME-1`'s shipped "ordered featured → random across businesses" generalised,
and ADR-076 §9's posture for Discover: a stated lever with no stated value leaves a **seeded draw**.

Three properties of the seed, each asserted:

- **Stable within a day.** A reader refreshing sees the same shelf; the response carries `seedDay` so that
  is explainable rather than mysterious.
- **The shelf is part of it.** A listing that is both new and nearby would otherwise sit at the same
  relative position in Hot & New and in Near you, and two shelves on one page would visibly agree.
- **The viewer is not part of it.** With no weights there is no personalisation to express, so a shuffled
  shelf is a daily selection _for a market_ and saying so is better than seeding on an account and calling
  it Recommended. q576.

The fallback is chosen by asking whether `applyRanking` actually built a wrapper — `ranked !== pool` —
rather than by re-deriving the condition. That catches the case a re-derivation gets wrong: weights are
set, but every weighted term is unanswerable for _this_ request (a `location` weight with no point), so the
wrapper is not built and the pool would score zero. Mutation-checked: removing it fails three tests.

### 4. "People also search for" is **not** co-occurrence, and cannot be

The shelf's name promises "people who searched this also searched that". **This platform cannot answer
that**, by design: `search_query_stats` carries no account id and no session id (q67), and
`analytics_events` writes `null` into its `user_id` on every search. There is nothing to co-occur _by_.

Two shapes were put to the user:

- **a new session-scoped trail** — the literal reading, which means starting a browsing history subject to
  `AUTH-6` where there deliberately is none, with an erasure contributor and a retention rule, reversing
  q67 for that table;
- **a relation over public aggregates** — two phrases are related when the documents they _find_ overlap.

**The second was chosen.** Every input is already public, so the table holds no personal data, needs no
`DataRightsRegistry` contributor, and an erasure has nothing in it to remove.

The consequence is stated rather than hidden, on the type, on the route and in the table's own
`COMMENT ON TABLE`: two phrases people genuinely search together but that find different things —
"dentist" and "pharmacy" on one errand — are **not** related here, and two phrases nobody ever searched
together but that find the same listings are. That is a different relation from the one the name promises,
and it is the one that can be computed from rows that are already public. q574.

Mechanically: a nightly job in the **`indexer`** deployable takes the published phrases, searches each one,
scores every pair with `queryOverlapScore` (Jaccard — the denominator is what stops a very broad phrase
being related to everything), and **replaces the whole set in one transaction** (P64's rule for a ranked
set: a phrase that has fallen below the floor must stop being answered, which an upsert would never do).

The population is the suggestion panel's and passes the same two rules — `search.suggestions.minSearches`
as a `HAVING`, and `isPublishableQueryText` on what is left — because a related phrase is shown to _other_
people exactly as a suggestion is. Reusing those settings rather than adding a second pair keeps one answer
to "may this phrase be shown to a stranger".

**A gap was found while proving that and is pinned rather than fixed:** `scrubPii`'s `PHONE` pattern caps
its first digit block at four, so `07700 900123` is not recognised and the phrase is published. `/search/
suggest` has had exactly that exposure since P83b. Widening the pattern touches the AI prompt scrubber and
OTel's query redaction as well, and brings its own false positives, so it is q578 with a test that fails
the day somebody fixes it.

### 5. The pools are measured against `ranking.scales` — no second set of numbers

"How far is nearby", "how long is new" and "how many is popular" each have one answer per market, and
`ranking.scales` already states all three, in those words: ninety days is "a quarter, after which 'new' has
stopped meaning anything to a reader"; fifty reviews is "a listing people have actually been to"; fifty
kilometres is `feed.proximity_radius_km`'s metropolitan area.

A `recommendation.scales` beside them would be two answers to one question in one market — the argument
that already made `locationScaleKm` equal `feed.proximity_radius_km`. So a discovery pool reads a key named
`ranking.*`, deliberately.

For the same reason `recommendation.weights` is **the same schema object** as `SearchRankingWeightsSchema`
rather than a copy of its six fields. §5 row 6 gives one list of terms for "Ranking/recommendation models &
weights" and §38 lists the three weight keys side by side; nothing says the vocabularies differ. Sharing
the object makes that true mechanically: `engagement` is refused in both places for one reason (q572), and
a seventh term can only ever be added to both at once. The two **keys** stay separate because the numbers
are a different judgement — a market may want proximity to decide a shelf and relevance to decide a search.

`recommendation.weights` was also re-scoped from the P21 placeholder's `global` to **`region`**, because
the scales it is applied over are region-scoped and a global weight over a regional scale is half a
judgement.

### 6. `popular` names three entity types, not four

An event carries neither `reviewCount` nor `memberCount`, so it could never clear a popularity floor
however many people came. Listing it would put a type in the shelf's vocabulary that can never appear in
the shelf. What it would take is the change q572 describes for `engagement` — a count on `SearchDocument`,
supplied by the module that owns the rows, and a **rebuild** rather than a toggle. q575.

Two further consequences are stated rather than hidden. On a deployment where `REV-1` has not filled
`reviewCount`, Popular is groups and nothing else — which is the correct answer to "what is popular" before
anybody has reviewed anything, and a floor low enough to always match would make the shelf a synonym for
the directory. And because no affinity contributor answers with **categories** (q573), `recommended` is
narrower for groups and events than for businesses.

### 7. A shelf has no cursor

`/search` pages because somebody asked a question. A shelf is a band on a page — §5 gives the consumer
"Browse" — and the reader who wants more of one wants `/search` with the equivalent filters, which already
exists and already pages properly.

Minting a cursor here would mean promising a position in an ordering that changes underneath it in two ways
at once: a reader who joins a group changes their own Recommended pool, and the daily seed rotates.
`fingerprintOf` exists on the search path precisely because that is hard, and the honest answer for a shelf
is not to promise a position in it. q577.

### 8. Nothing here fails a page, and nothing here reaches `people`

A discovery page is several independent questions, so one shelf's query failing is logged and comes back
empty rather than failing the others — `FeedSectionRegistry`'s posture, for its reason.

`PUBLIC_SEARCH_TYPES` is applied first and always, so no `search.index_rules` row can make a dating profile
appear on a browse shelf (ADR-073). Each shelf then intersects its own catalogue with what the rules leave,
**and** filters on `entityType`, because a type an administrator turned off must stop being returned even
though its index still exists and still holds documents. Mutation-checked: removing the filter fails a test.

`near_you` without a point is refused rather than drawn, and the refusal is reported
(`unavailableReason: 'location_required'`) — a reader shown an empty shelf otherwise has no way to tell
that from a neighbourhood with nothing in it.

## Consequences

- A fresh deployment serves every shelf on the day it ships, with no config write: each is its pool in a
  daily shuffle. Turning the feature "on" is one `recommendation.weights` row, with no reindex, no rebuild
  and no restart — unlike `search.vector`, which is a mapping (ADR-092 §3).
- `GET /discovery/related` answers nothing until the nightly build has run **and** phrases have cleared the
  volume floor. That is a directory nobody has asked enough questions of, not a broken feature, and the
  empty answer is correct rather than degraded.
- The `indexer` deployable gains a second schedule and a second job name. They are registered independently,
  so one failing does not leave the other unregistered.
- `SearchIndexService` gained `aggregate()` — deliberately returning `unknown`, because an aggregation's
  shape is decided by the body the caller sent and a type asserted there would be a guess applied to every
  future caller.
- **A suggested group may be one the reader has already joined**, because the affinity that narrows the
  pool is derived from their memberships. Excluding it needs row ids, and the registry answers in taxonomy
  ids on purpose — the honest fix is a narrower second question asked of the owning module, which is a port
  this module does not have. Stated where somebody meets it, and q579.
- Adding a shelf is a `DISCOVERY_SHELVES` entry, a row in `DISCOVERY_SHELF_TYPES` and a `case` in
  `buildPoolFilters`. Adding a _ranking signal_ to one is still ADR-093's answer: a document field, a term,
  and a rebuild.
- Two things this deliberately did not build: the Super Admin's Discovery ▸ Recommendations console, which
  TASK-095 owns, and the consumer surfaces, which TASK-083d owns. `recommendation.weights` is written
  through `/admin/config` until then, like every other catalogued key with no bespoke screen.
