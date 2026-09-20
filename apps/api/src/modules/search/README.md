# `search` module

**PRD areas:** `SRCH-1`, `SRCH-2`, `SRCH-3`, `SRCH-5`, `BIZ-6` (data side) ·
**Implemented by:** P21 · TASK-021; P83b · TASK-083b (`SRCH-2`) ·
**Source of truth:** PDD §11, §5.1 OpenSearch, §16 · feature map §5, §40 (Discovery) · ADR-028, ADR-092

Indexing pipeline, query parsing, filters, sponsored slots, semantic and natural-language search,
suggestions, query analytics and the administrator settings behind all of it.

## The one seam other modules touch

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

|                      | `api-core` (`indexer: false`)                    | `indexer` (`indexer: true`)                                                                          |
| -------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Controllers          | `/search`, `/admin/search`                       | —                                                                                                    |
| CDC consumers        | —                                                | the `@OnDomainEvent` handlers (entity CDC, reviews, and the three account-scoped routes to `people`) |
| Reindex + BullMQ     | —                                                | `ReindexService`, `RebuildService`, `IndexerProcessor`, the daily schedule                           |
| `SRCH-2` query side  | the embedding, parse, suggest and voice services | — (the indexer runs no query)                                                                        |
| `SearchIndexService` | yes (queries, index templates)                   | yes (writes)                                                                                         |
| `DocumentEmbedder`   | yes                                              | yes — in **both**, so a document is not embedded by which process wrote it                           |

`@OnDomainEvent` handlers are discovered from the container, so an API replica carrying one would
join the consumer group and start indexing — which is what the separate image exists to prevent.

## The five things worth knowing before changing anything here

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

**`search.vector` is a mapping; everything else `SRCH-2` added is a query.** The same asymmetry
synonyms and typo tolerance have, and it bites harder here: a `dynamic: 'strict'` mapping **rejects
the whole document** when it carries a field the mapping lacks, so turning the vector on and running a
_reindex_ would not merely fail to add vectors — it would stop indexing every listing the embedder
touched. Turning it on is `POST /admin/search/rebuild`. `search.hybrid`, `search.nl`, `search.voice`
and `search.suggestions` are read per search and are live on the next one.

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

|                                                |                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Ranking weights, personalization               | `SRCH-4` · P83c — admin-tunable signals and the discovery modules                                                             |
| The consumer and console surfaces for `SRCH-2` | P83d — the suggestion panel, the interpretation chips, the microphone                                                         |
| The ads auction behind sponsored slots         | `ADS-1` · P79 — `modules/ads`' `SPONSORED_UNITS`, injected `@Optional()`; its units are pinned after the editorial slots here |
| `rating` / `reviewCount` values                | `REV-1` · P22 (the fields are indexed, unfilled)                                                                              |
| `group`, `event`, `people` documents           | P42, P43, P65 — `people` is maintained here and read only through `PEOPLE_INDEX`, never `/search`                             |
| Analytics ingestion API and rollups            | `ANA-1` · P89 (`analytics_events` and one writer are here)                                                                    |
