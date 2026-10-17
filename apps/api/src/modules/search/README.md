# `search` module

**PRD areas:** `SRCH-1`, `SRCH-2`, `SRCH-3`, `SRCH-4`, `SRCH-5`, `BIZ-6` (data side) ·
**Implemented by:** P21 · TASK-021; P83b · TASK-083b (`SRCH-2`); P83c · TASK-083c (`SRCH-4` ranking);
P83e · TASK-083e (`SRCH-4` discovery shelves) ·
**Source of truth:** PDD §11, §5.1 OpenSearch, §16 · feature map §5, §40 (Discovery) · ADR-028, ADR-092,
ADR-093, ADR-094

Indexing pipeline, query parsing, filters, ranking, sponsored slots, semantic and natural-language
search, suggestions, the discovery shelves, query analytics and the administrator settings behind all
of it.

## The two seams other modules touch

`SearchDocumentRegistry`. This module reads **no other module's tables**, so the module that owns an
indexable row is the module that turns it into a document:

```ts
onModuleInit(): void {
  this.searchDocuments.register({
    index: 'business',
    load: async (ids) => …,   // a document, or `null` to delete it
    scan: async (cursor, size) => …,  // the full-reindex walk
  });
}
```

`load` answering `null` is how a document _leaves_ the index — one value for "unpublished",
"archived", "made private" and "gone", because from here they are one instruction. `load` and `scan`
are one interface because a source with only the first would index every future change and none of
the rows that already exist.

**A module absent from `IndexerModule` is a module whose rows are never indexed**, silently — the
same class of failure `DataRightsRegistry` has, and the one thing to check when adding a module that
owns searchable rows. `test/composition-roots.test.ts` catches the wiring half.

A source builds the **words** and nothing else. Since P83b the `SRCH-2` vector is attached to the
finished document by `DocumentEmbedder`, on the way into the index, so a module that owns indexable
rows never learns that a model exists, which vendor answers or how wide a vector is. Three rules make
that cost money rather than time: a document whose words have not changed is **not re-embedded** (the
fingerprint rides beside the vector and covers the model and the dimension too), an embedding failure
writes the document **without** a vector rather than not writing it, and a refusal that cannot change
within a run stops the run asking.

**`ViewerAffinityRegistry`** is the second seam, added by P83c for `SRCH-4`'s `interest` term. Same
shape, same argument — "what is this person interested in" is `group_members` and `event_participants`,
which this module may not read — and the contributor answers in the two vocabularies a document actually
carries:

```ts
onModuleInit(): void {
  this.affinity.register({
    name: 'group',
    affinityOf: async (userId) => ({ categoryIds: [], topicIds: … }),
  });
}
```

**A contributor that throws is left out**, which is `EventAttendanceRegistry`'s posture rather than
`GroupSignalRegistry`'s: a reputation computed with a source missing is a _wrong score_, while a ranking
computed with one missing is a slightly less personal ordering of a result list that is otherwise correct.
A process with no contributor — the indexer, which never runs a query — simply has an empty registry.

The profile's `interests` are deliberately **not** a contributor: they are a third vocabulary
(`content_catalog_items` keys) with no mapping to categories or topics, and no contributor answers with
categories at all today, so the term does more for a group or event search than for a business one
(PRD §12 q573).

Two other exports. Since P44, **`VENUE_INDEX`**, an id-only venue query over `business_index`
(venue-capable, capacity, category, radius, the shared typo-tolerant text clause) that
`modules/business`' venue search hydrates from its own rows (ADR-052). Since P65, **`PEOPLE_INDEX`**,
one `search(body)` bound to `people_index` for `modules/dating`'s candidate query — the only reader
that index has, because `/search` never returns `people` whatever `search.index_rules` says
(`PUBLIC_SEARCH_TYPES`; ADR-073). Nothing else is exported. There is no `SearchIndexService` for
other modules, so none can write a document directly and bypass the source that is supposed to
build it.

## Two deployables

`SearchModule.forRoot({ indexer })` is the split PDD §16 asks for.

|                          | `api-core` (`indexer: false`)                    | `indexer` (`indexer: true`)                                                                                    |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Controllers              | `/search`, `/admin/search`                       | —                                                                                                              |
| CDC consumers            | —                                                | the `@OnDomainEvent` handlers (entity CDC, reviews, and the three account-scoped routes to `people`)           |
| Reindex + BullMQ         | —                                                | `ReindexService`, `RebuildService`, `IndexerProcessor`, the daily schedule                                     |
| `SRCH-2` query side      | the embedding, parse, suggest and voice services | — (the indexer runs no query)                                                                                  |
| `SearchIndexService`     | yes (queries; boot creates missing indexes)      | yes (writes; boot and reindex create missing indexes)                                                          |
| `DocumentEmbedder`       | yes                                              | yes — in **both**, so a document is not embedded by which process wrote it                                     |
| `SRCH-4` ranking         | `ViewerAffinityService` reads the registry       | — (no query, so nothing asks what a viewer likes)                                                              |
| `ViewerAffinityRegistry` | yes                                              | yes — in **both**, because the contributors live in `EventModule` and `GroupModule`, which the indexer carries |

`@OnDomainEvent` handlers are discovered from the container, so an API replica carrying one would
join the consumer group and start indexing — which is what the separate image exists to prevent.

**`db:migrate:search` is neither.** The release's migration hook boots `EnsureIndexesModule`
(`scripts/ensure-indexes.module.ts`): `SearchIndexService`, `DocumentEmbedder` and the stores and
`ConfigStore` they read, with no queue, no worker and no consumer. Until TASK-108j it booted
`IndexerModule`, whose processor took a due `search.related-queries` job off the indexer queue during
the v0.6.0-rc.4 pre-run and dead-lettered it as the context closed — and whose twenty-odd
`@OnDomainEvent` handlers joined their consumer groups for the length of a migration.
`ensure-indexes.module.test.ts` holds the root to that.

**Only `db:migrate:search` puts index templates** (TASK-108n). `ensureIndexes` puts the five templates,
then calls `createMissing`; boot in either deployable and the reindex job call `createMissing` alone,
because the indexer's OpenSearch user (`jeiger_indexer`) is refused `indices:admin/index_template/put`
and is not meant to have it. `createMissing` sends the settings and mappings in the create request, as a
rebuild's `createBuildTarget` does, so an index it makes is mapped whether or not the template exists. A
changed `search.synonyms` / `search.vector` reaches the stored templates at the next release (PRD §12
q1216); a rebuild applies it to the live index straight away. `search-indexer-role.integration.test.ts`
runs the job and the boot hook as `jeiger_indexer` and the template put as `jeiger_api`, both roles read
from the values file.

## The six things worth knowing before changing anything here

**Opening hours are `date_range`, not a boolean.** A search cannot evaluate a wall clock: every
listing has its own zone. The contributor expands the schedule into concrete UTC intervals over
`search.open_now_horizon_days`, and "open now" becomes a `term` query on an instant. A daily job
re-expands a document before its horizon runs out — without it a listing reports itself closed
forever, with nothing having changed and no event to notice.

**A reindex upserts and then sweeps.** It deletes what it did not write _and_ that predates the run,
so a change-data-capture write landing mid-run survives. Two runs leave the identical set. It never
swaps an alias, because a naive swap loses every CDC write made while the new index was building —
which is what `RebuildService` had to buy back before a mapping could change (see _Operating it_).

**Filters come from the taxonomy.** An attribute with a `filterMapping` is filterable the moment an
administrator catalogues it — three dynamic templates, and one shared pair of functions in
`@jeiger/contracts` (`buildAttributeValues` writes the path `attributeFieldPath` reads). Never add a
named field for something an attribute could express; `GET /search/filters` serves the panel from
the same source.

**A semantic search is a different query shape, with a cursor it cannot choose.** `SRCH-2`'s blend is
OpenSearch's `hybrid` query plus an **inline** `normalization-processor` — a `knn` clause with boosts
in the ordinary `bool` would not blend, because BM25 is unbounded and a vector score is not. Three
things about that query were established against the cluster and are why the code looks as it does:
with **no** pipeline it returns the sub-queries concatenated, with sentinel scores and duplicate
documents; with **one** sub-query and `min_max` it scores everything `1.0`; and it **refuses**
`_score` beside any other sort, so `search_after` is impossible and paging is an offset bounded by
`search.hybrid.paginationDepth`. Which is why `fingerprintOf` carries the **mode**: a keyword ordering
and a hybrid ordering of one query are two orderings, and a cursor from one is not a position in the
other. A hybrid cursor whose vector cannot be reproduced **ends the scroll** rather than silently
resuming the other one.

**A ranking is a wrapper, and five cluster facts decide its shape.** `SRCH-4`'s weights become a
`function_score` around the query (`applyRanking`), so they change `_score` and never the result set —
every filter still decides what matches and the `search_after` cursor still works because the sort still
ends in the id. Five things were established against the 3.8 cluster and each one changed the code: a
**decay function on a document missing its field scores 1.0** (so every `gauss` is guarded by `exists`);
with **no** function matching, `function_score` falls back to a neutral 1.0 (so an always-matching base
function is what makes that guard work, and what makes the multiplier `1 + Σ`); `field_value_factor` with
`missing: 0` does **not** have that problem; a **filter-only query scores 0.0** (so `boost_mode` is
`multiply` with words and `sum` without, or a browse would come back in document-id order); and
`function_score` **cannot wrap** a `hybrid` but **can be** one of its sub-queries. `ranking.weights` has
no default, so a deployment that has set none produces the identical body it produced before P83c — and
`fingerprintOf` carries a signature of the weights, the scales and the viewer's affinity, because a reader
who joins a group has changed their own ordering.

**`search.vector` is a mapping; everything else `SRCH-2` added is a query.** The same asymmetry
synonyms and typo tolerance have, and it bites harder here: a `dynamic: 'strict'` mapping **rejects
the whole document** when it carries a field the mapping lacks, so turning the vector on and running a
_reindex_ would not merely fail to add vectors — it would stop indexing every listing the embedder
touched. Turning it on is `POST /admin/search/rebuild`. `search.hybrid`, `search.nl`, `search.voice`
and `search.suggestions` are read per search and are live on the next one.

## The discovery shelves (`discovery/`, P83e)

`GET /discovery` draws the six card shelves feature map §5 row 6 names, `GET /discovery/interests`
answers taxonomy topics and `GET /discovery/related` answers phrases — three routes because those are
three shapes, and one polymorphic `/discovery/:module` would make a client parse a union to find out
what it asked for. All three are `@Public()` and none carries `@Requires()`: §29 sells no tier of
browsing, so a feature key would refuse every account at `can()`'s `plan` step. No waiver is filed
either, because `requires-sweep.e2e.test.ts` sweeps mutating routes only.

**A shelf is a pool and an order, and they are different things.** The pool is a filter and it is what
the shelf's name promises — `hot_and_new` is `createdAt` inside `ranking.scales.recencyScaleDays`,
`popular` is a count above `popularityReference`, `near_you` is inside `locationScaleKm`. The order is
`recommendation.weights`, applied inside the pool by the same `applyRanking` the search path uses.
Keeping them apart is the point: turn `popularity` up to 100 and Hot & New is **still only new
things**, because Hot & New is not a sort.

**The pools read `ranking.scales`, deliberately.** "How far is nearby", "how long is new" and "how
many is popular" each have one answer per market and that file already states all three. A
`recommendation.scales` beside them would be two answers to one question — the argument that made
`locationScaleKm` equal `feed.proximity_radius_km`. For the same reason `RecommendationWeightsSchema`
**is** `SearchRankingWeightsSchema`, not a copy: one vocabulary, so `engagement` is refused in both
places for one reason (PRD §12 q572).

**With no weights a shelf is its pool in a seeded daily shuffle.** A wordless filter-only query scores
every hit `0.0`, so "no weights" cannot mean "no ordering clause" or a shelf comes back in document-id
order. `orderPool` asks `applyRanking` whether it actually built a wrapper (`ranked !== pool`) rather
than re-deriving the condition — which is what catches "weights are set but every weighted term is
unanswerable for this request". The seed carries the **shelf** (two shelves on one page must not
agree) and not the **viewer** (q576).

**"People also search for" is not co-occurrence, and cannot be.** `search_query_stats` carries no
account id and no session id (q67), so nothing here can say two phrases were typed by one reader.
`search_related_queries` holds how far two phrases' **result sets** overlap, rebuilt nightly by
`RelatedQueriesBuilder` in the `api-worker` deployable (the `search-discovery` queue; it ran in the
indexer until TASK-108z, whose SELECT-only role refused every run) and replaced whole in one transaction. Every input
is already public, so the table holds no personal data and has **no erasure contributor** — which is
the test of that claim rather than a convenience. Say so wherever it is described; the shelf's name
promises the other thing. PRD §12 q574.

**A shelf has no cursor** (q577), **one failing shelf does not fail the page**, and
`PUBLIC_SEARCH_TYPES` is applied before `search.index_rules` so no config row can put a dating profile
on a browse shelf.

## Operating it

```
pnpm --filter api search:reindex [business|product|group|event|people …]
POST /api/v1/admin/search/reindex   { "indexes": ["business"], "reason": "…" }
POST /api/v1/admin/search/rebuild   { "indexes": ["business"], "reason": "…" }
```

**Two operations, because two kinds of change need two different things.**

| changed                                            | run       |
| -------------------------------------------------- | --------- |
| a taxonomy label, a listing, nothing in particular | `reindex` |
| `search.synonyms` — analyzers are index settings   | `rebuild` |
| `search.vector` — the mapping gains a field        | `rebuild` |

A **reindex** upserts into the live index and sweeps what it did not write: idempotent, interruptible,
safe beside change-data capture, and the index stays complete throughout. It cannot change a mapping or
an analyzer, because neither can be altered on a live index.

A **rebuild** (P83b) builds a new index with the settings as they are _now_ and moves the alias onto it
in one atomic step. Change-data capture dual-writes into it throughout — the new index carries a second
alias, `<alias>-building`, which `writeTargetsOf` resolves before every write — so nothing landing
mid-run is lost, which is the failure `reindex.service.ts` cites as the reason _it_ does not swap. It
waits four seconds before walking, and `REBUILD_DUAL_WRITE_SETTLE_MS` says why. It is **not idempotent**
(a retry builds a second index), so a failure dead-letters immediately; the alias is left exactly where
it was, so a failed rebuild costs staleness and never a search.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through `SearchDocumentRegistry` or not
  at all; this module reaches others through their exported services (`AttributeService`,
  `CategoryService`, `LocationService`, `ConfigStore`, `AnalyticsEventsService`).
- Every admin route carries `@AdminOnly()` **and** names a permission —
  `permission.search.read` or `permission.search.edit`. `test/admin-routes.e2e.test.ts` sweeps for it.
- The public routes carry no `@Requires`: searching is not a capability anybody sells, and a gate
  with no entitlement behind it reads as enforcement while enforcing nothing. **`POST /search/voice`
  is the one route here that needs a session**, and the reason is money rather than privacy: a
  transcription is a per-call vendor charge on a recording nothing can cache, so an anonymous route
  would be a money faucet with no account to rate-limit. It carries no `@Requires` either — §29 sells
  no tier of voice search — and is waived `universal` in the sweep, whose assertion for that reason
  is that the route is **not** `@Public()`. The throttle bucket is asserted separately, in
  `test/modules/search/controllers.test.ts`, because `universal` covers sixty routes and only this
  one runs a model.
- Product rules are `config` rows (`search.*`), never constants here. Settings are written through
  `ConfigStore.set`, so there is one writer to `config` and one audit action.
- Nothing this module holds is personal. `search_query_stats` carries no account id in any form (PRD
  §12 q67), the voice route stores no audio, and a phrase is only shown back to _other_ people once
  it has passed a volume floor **and** the platform's PII scrubber — two rules that catch different
  things. The floor counts **searches, not searchers**, and it cannot count searchers without
  attributing a query to somebody; the scrubber is what catches the phrase no count can, because an
  address five hundred people searched for is still an address.

## Not here, and where it is

|                                                   |                                                                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| The consumer and console surfaces for the shelves | `SRCH-4` · P83d (consumer), P95 (Discovery ▸ Recommendations); `recommendation.weights` is written through `/admin/config` until then |
| The consumer and console surfaces for `SRCH-2`    | P83d — the suggestion panel, the interpretation chips, the microphone                                                                 |
| The ads auction behind sponsored slots            | `ADS-1` · P79 — `modules/ads`' `SPONSORED_UNITS`, injected `@Optional()`; its units are pinned after the editorial slots here         |
| `rating` / `reviewCount` values                   | `REV-1` · P22 (the fields are indexed, unfilled)                                                                                      |
| `group`, `event`, `people` documents              | P42, P43, P65 — `people` is maintained here and read only through `PEOPLE_INDEX`, never `/search`                                     |
| Analytics ingestion API and rollups               | `ANA-1` · P89 (`analytics_events` and one writer are here)                                                                            |
