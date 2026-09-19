# `search` module

**PRD areas:** `SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6` (data side) · **Implemented by:** P21 · TASK-021 ·
**Source of truth:** PDD §11, §5.1 OpenSearch, §16 · feature map §5, §40 (Discovery) · ADR-028

Indexing pipeline, query parsing, filters, sponsored slots, query analytics and the administrator
settings behind them.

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

|                      | `api-core` (`indexer: false`)  | `indexer` (`indexer: true`)                                                                          |
| -------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Controllers          | `/search`, `/admin/search`     | —                                                                                                    |
| CDC consumers        | —                              | the `@OnDomainEvent` handlers (entity CDC, reviews, and the three account-scoped routes to `people`) |
| Reindex + BullMQ     | —                              | `ReindexService`, `IndexerProcessor`, the daily schedule                                             |
| `SearchIndexService` | yes (queries, index templates) | yes (writes)                                                                                         |

`@OnDomainEvent` handlers are discovered from the container, so an API replica carrying one would
join the consumer group and start indexing — which is what the separate image exists to prevent.

## The three things worth knowing before changing anything here

**Opening hours are `date_range`, not a boolean.** A search cannot evaluate a wall clock: every
listing has its own zone. The contributor expands the schedule into concrete UTC intervals over
`search.open_now_horizon_days`, and "open now" becomes a `term` query on an instant. A daily job
re-expands a document before its horizon runs out — without it a listing reports itself closed
forever, with nothing having changed and no event to notice.

**A reindex upserts and then sweeps.** It deletes what it did not write _and_ that predates the run,
so a change-data-capture write landing mid-run survives. Two runs leave the identical set. It never
swaps an alias, because a swap loses every CDC write made while the new index was building.

**Filters come from the taxonomy.** An attribute with a `filterMapping` is filterable the moment an
administrator catalogues it — three dynamic templates, and one shared pair of functions in
`@jeiger/contracts` (`buildAttributeValues` writes the path `attributeFieldPath` reads). Never add a
named field for something an attribute could express; `GET /search/filters` serves the panel from
the same source.

## Operating it

```
pnpm --filter api search:reindex [business|product|group|event|people …]
POST /api/v1/admin/search/reindex   { "indexes": ["business"], "reason": "…" }
```

Both are safe at any time — the index stays serving throughout. **A reindex is required after** a
`search.synonyms` change (analyzers are index settings) and after a taxonomy rename (a CDC handler
that rewrote every document under a renamed category would be an unbounded job on a hot path).

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through `SearchDocumentRegistry` or not
  at all; this module reaches others through their exported services (`AttributeService`,
  `CategoryService`, `LocationService`, `ConfigStore`, `AnalyticsEventsService`).
- Every admin route carries `@AdminOnly()` **and** names a permission —
  `permission.search.read` or `permission.search.edit`. `test/admin-routes.e2e.test.ts` sweeps for it.
- The public routes carry no `@Requires`: searching is not a capability anybody sells, and a gate
  with no entitlement behind it reads as enforcement while enforcing nothing.
- Product rules are `config` rows (`search.*`), never constants here. Settings are written through
  `ConfigStore.set`, so there is one writer to `config` and one audit action.

## Not here, and where it is

|                                                 |                                                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Ranking weights, personalization                | `SRCH-4` · P83                                                                                                                |
| Suggestions, trending, semantic/NL/voice search | `SRCH-2` · P83 (`search.vector` is the switch, off)                                                                           |
| The ads auction behind sponsored slots          | `ADS-1` · P79 — `modules/ads`' `SPONSORED_UNITS`, injected `@Optional()`; its units are pinned after the editorial slots here |
| `rating` / `reviewCount` values                 | `REV-1` · P22 (the fields are indexed, unfilled)                                                                              |
| `group`, `event`, `people` documents            | P42, P43, P65 — `people` is maintained here and read only through `PEOPLE_INDEX`, never `/search`                             |
| Analytics ingestion API and rollups             | `ANA-1` · P89 (`analytics_events` and one writer are here)                                                                    |
