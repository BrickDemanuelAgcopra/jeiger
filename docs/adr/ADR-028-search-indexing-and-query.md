# ADR-028 — Search: a document-source registry, opening hours as ranges, and a reindex that sweeps rather than swaps

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P21 · TASK-021
**Requirements:** `SRCH-1` · `SRCH-3` · `SRCH-5` · `BIZ-6` (data side)
**Design:** PDD §11; PDD §5.1 OpenSearch; PDD §16 `indexer`; feature map §5, §40 (Discovery)

## Context

`infra/opensearch` shipped at P05 with the client, the prefixed index names and an
`IndexTemplateRunner` whose registry was left empty on purpose — "mappings are a search design
decision … PDD §11 assigns them to the `search` module's own prompt". `src/indexer.ts` was still
`runWorkerPlaceholder('indexer')`, the last of PDD §16's three worker roles never to have been
given work. Nothing in JEIGER had ever written an OpenSearch document.

Four things were waiting on that:

- `SEARCH_INDEXES` has named five indexes since ADR-004, and none existed.
- `BIZ-6`'s result card — "rating, review count, price, categories, distance, open/closed,
  sponsored label, badges, AI snippet, media" — had no source.
- `SRCH-5`'s sponsored slots and search analytics had nowhere to live.
- `AttributeFilterMapping` has carried `field`, `kind` and `control` since P16, described in
  `taxonomy.ts` as "the attribute's contract with `search`", with nothing on the other side of it.

Feature map §5 also names four Super Admin surfaces by description and gives values for none:
"synonyms", "typo tolerance", "Index rules" and "editorial featured results".

## Decisions

### 1. Documents are built by the module that owns the row, through a registry

`modules/search` may not read `businesses`, `products`, `groups`, `events` or `profiles`
(CLAUDE.md). The obvious alternative — a service in `search` that knows all five — is also the one
that rots: every later prompt adding an indexable entity would have to remember to edit a file in a
module it is not working in, and **nothing would fail if it forgot**. The entity would simply never
appear in search.

So `SearchDocumentRegistry` is a contributor seam, the shape `DataRightsRegistry`,
`ModeEligibilityRegistry` and `MediaOwnerRegistry` already use. A module registers
`{ index, load, scan }` in its own `onModuleInit`.

Two properties are load-bearing:

- **`load` answering `null` for an id means _delete that document_.** One value for "unpublished",
  "archived", "made private" and "gone", because from the indexer's side they are one instruction —
  and asking the source to distinguish them would mean `modules/search` learning what each module's
  states mean.
- **`load` and `scan` are one interface.** A source with only `load` would index every _future_
  change and none of the rows that already exist, which is a half-built index that looks like a
  working one.

The consequence is the same one the erasure registry has: **a module absent from `IndexerModule` is
a module whose rows are never indexed**, silently. `test/composition-roots.test.ts` now sweeps four
deployables rather than three, which is what catches the wiring half of that.

### 2. "Open now" is a `date_range` field, not a boolean

`SRCH-3` asks for an open-now filter. A stored boolean cannot answer it: it is stale the moment it
is written, and refreshing one per minute per document is not a thing anybody does. Nor can the
query evaluate a wall clock — every listing has its own time zone, and no query language applies
per-document zones to `now`.

So the contributor expands the schedule through the hours engine into concrete UTC intervals over
`search.open_now_horizon_days` and indexes them as a multi-valued `date_range`. "Open right now" is
then `{"term": {"openWindows": {"value": <now>}}}` — **exact** rather than approximated, evaluated
per query, with nothing to refresh. The same ranges give `BIZ-6`'s card its `closesAt`/`opensAt` at
read time with no second store read.

This needed one new pure export, `openingWindows`, lifted out of `business-hours.ts`'s private
`openingsStartingOn`; `evaluateOpenState` was refactored onto it, so there is one implementation of
"when is this open" rather than two that could disagree.

The two closure states ride **beside** the windows rather than inside them, because
`openingWindows` drops a closed date entirely — a closure is the absence of an opening — and `BIZ-6`
renders "Temporarily closed" and "Closed" as different badges. Without them the card could not tell
either from an ordinary closed day.

A listing whose time zone cannot be established gets **no windows at all**, which the card reads as
"hours unknown". Guessing UTC would report a Sydney restaurant shut to everybody, which is the
failure `HoursService` already refuses to make.

The cost is a daily job: a document has to be re-expanded before `openWindowsUntil` runs out, or the
listing reports itself closed forever with nothing having changed and no event to notice it.

### 3. A reindex upserts everything and sweeps what it did not write

The textbook approach is to build a new index and move an alias. It is rejected here for one
concrete reason: documents written by change-data capture _during_ the build go to the old index,
and the swap throws them away. Recovering them needs a delta pass, a dual write or a freeze — three
kinds of complexity paid for an operation that runs a few times a year.

Instead a run stamps every document it writes with its run id, and then deletes everything that is
**not stamped with it and was written before the run started**. The second half of that condition is
what makes it safe to run live: a CDC write that lands mid-run carries no stamp but a later
`indexedAt`, and it is the newest truth about that entity — newer than anything the walk read.

The properties that follow are exactly the ones a rebuild needs: idempotent (two runs leave the
identical set), safe under concurrent writes, and interruptible (a run that dies leaves a
consistent, slightly stale index rather than half of one, because nothing is deleted in advance).

The alias over `<name>-000001` still ships, because a _mapping_ change — a synonym edit, a
`knn_vector` field turned on — is the case this does not cover, and an index created under the
alias's own name could never be replaced.

### 4. Filters come from the taxonomy, and the fourteen named ones are not hard-coded

The P21 prompt names fourteen business filters (Wi-Fi, parking, dog-friendly, outdoor seating, happy
hour, accessibility, reservation, waitlist, RAQ, delivery, takeout…). `TAX-3` deliberately seeds
attribute **groups** and no attributes or options — "a seeder that invented the second would ship an
answer to a question nobody asked" — so hard-coding fourteen fields would contradict a decision
already recorded, and would leave the fifteenth needing a deployment.

So filters split in two:

- **Structural filters** are named fields, because they come from `businesses` _columns_: open now,
  price level, rating, distance, venue-capable, badges, media.
- **Everything else is the taxonomy's.** An attribute with a `filterMapping` is filterable the
  moment an administrator catalogues it, through three `dynamic_templates`
  (`attributes.bool.*`, `.terms.*`, `.number.*`) and one shared pair of functions:
  `buildAttributeValues` writes the path `attributeFieldPath` reads. Both live in
  `@jeiger/contracts`, because a derivation living in only one of the indexer and the query builder
  is a filter that silently matches nothing the first time they drift.

A select answer is stored on the row as an option **id** — `validateAttributeValue` requires that,
so a rename does not unset it on every listing — and indexed as the option **key**, because a filter
arrives from a URL and a URL full of uuids is one nobody can read, share or keep working across a
rebuilt catalogue. `buildAttributeValues` is where the two vocabularies meet.

The mapping is otherwise `dynamic: 'strict'`, so a source that starts writing an unexpected field
fails loudly at the indexer rather than having the value guessed at — where the first sign would be
a filter that stopped matching.

### 5. Sponsored slots are pinned, resolved through the index, and first-page only

`SRCH-5` requires "sponsored/featured results with clear labeling"; feature map §5 gives the Super
Admin "editorial featured results" and P79 the auction. P21 implements the first.

A slot is a `search_featured_slots` row with three nullable scope columns where **null means any**,
and the matching rule (`featuredSlotMatches`, `rankFeaturedSlots`) lives in `@jeiger/contracts` so
the admin console's preview and the API apply the identical one. Specificity beats position, or a
platform-wide slot at position 0 would bury every slot written for one search. A set dimension must
match: a slot pinned to `category = coffee` does **not** fire on "everything near me", which is a
search a coffee shop would love to be pinned in and which is not a coffee search.

Slots are fetched **by id through the same index**, with the same `searchable: true` filter every
organic hit passes — so one naming a suspended listing, an archived product or a deleted row simply
does not appear, rather than rendering a card with nothing behind it. No second table has to be kept
in step with the index.

They are prepended to the **first page only**: a placement repeated at every scroll step would be
one advertisement shown ten times, and the cursor would have to carry which ones had already been
seen.

`SearchResultCard.sponsored` is a plain boolean. `SRCH-5` requires clear labelling, and a label
distinguishing "bought" from "chosen by us" would be an admission the reader does not need and the
requirement does not ask for.

### 6. Query analytics are written twice, to two stores, for two questions

Every search appends an `analytics_events` row (Cassandra, PDD §5.1) **and** upserts a per-day,
per-normalised-query row in `search_query_stats` (Postgres, this module's own).

The second exists because the question feature map §5 actually asks — "what are people searching
for, and what finds nothing?" — is a top-N over an aggregate, and Cassandra cannot order by a
counter. Answering it from the event stream needs the rollup job P89 owns, and the console would be
blank until then.

Neither write can fail a search: both are fire-and-forget, the rule `ActivityTrailService` follows.
Neither carries an account id, here or in the event: this counts what a population searched for, not
what a person did, and attributing a query to an account would make it a browsing history subject to
`AUTH-6` erasure that no module has registered an eraser for.

`analytics_events` therefore lands in P21 rather than P89, and `modules/analytics` opens with one
method — because a `search` module writing another module's table is exactly what CLAUDE.md forbids,
and the seam is cheaper to put in now than to retrofit around a second writer. Its partition key,
`((day, hour, event_type), ts, event_id)`, is the part that cannot be changed later, so it was
chosen for the volume the table will actually see rather than for its one producer.

### 7. Synonyms need a reindex; typo tolerance does not

`search.typo_tolerance` is a `multi_match` parameter, so a change is live on the next search.
`search.synonyms` is a `synonym_graph` filter, which is index _settings_ — so an existing index
keeps the analyzer it was created with, and a change takes effect only after a rebuild.
`/admin/search/reindex` is that rebuild, and the asymmetry is inherent to the analyzer rather than a
shortcut. The filter is **omitted entirely** when the list is empty rather than declared with
`synonyms: []`, because an empty synonym filter is the kind of edge case an analyzer is entitled to
reject and a rejected analyzer takes every search with it.

A taxonomy rename is in the same category and is deliberately _not_ a CDC subscription: reacting to
one `taxonomy.updated` by rewriting every document filed under a category would be an unbounded job
on a path that must stay small.

### 8. `GET /products/search` stays on Postgres

P20 wrote that P21 would move it onto `product_index`. P21 built the index and left that caller
alone.

The Theme picker is a _form control_: a business adds a product and looks for it as a theme seconds
later, and "more products from this venue" is a lookup within one listing rather than a discovery
query. Both need read-your-writes, which an index fed by an at-least-once event bus cannot promise —
a product missing from the picker that created it reads as a bug in the form, not as a stale index.
`SRCH-1`'s product search is `GET /search?types=product`, which is where ranking, geo, filters and
sponsored slots live. Two callers, two consistency requirements, two implementations.

### 9. No ranking weights, and no embedding dimension

`SRCH-4`'s admin-tunable weights (location, interest, date, popularity, engagement, quality,
sponsorship) are P83, and `CONFIG_KEYS_WITHOUT_DEFAULT` already refuses to invent numbers of that
kind. `SearchSort` therefore offers relevance, distance, rating, recency and price — five orderings
over a single field each, describable without a weight — and sponsored results are _pinned_ rather
than boosted. The field weights in `TEXT_SEARCH_FIELDS` are not that: they say a match on a name
means more than one in the middle of a description, which is a property of text search itself and no
more configurable than BM25's own constants.

`search.vector` ships `{ enabled: false, dimension: null }`, which is the position
`index-template.runner.ts` recorded before any of this was written: a default would fix an embedding
width before the model that produces it has been chosen. The field type is `knn_vector`;
`dense_vector` is Elasticsearch's name for the same idea and is not a type this cluster has.

## Consequences

- Five indexes exist and two are maintained. `group`, `event` and `people` have mappings and CDC
  subscriptions and no source — deliberately: a consumer group is created at the position its stream
  is at, so an indexer that first subscribed on the day groups shipped would miss every group
  created before it.
- `rating` and `reviewCount` are indexed as `null`/`0` until P22. The `minRating` filter and the
  `rating` sort work the moment they are filled; the fields exist now because adding one to a live
  index means a rebuild.
- A fourth Nest deployable exists (`indexer`), and `worker-entrypoint.ts` is deleted.
- `api-core` now writes `jeiger_analytics`, which the local Cassandra grants did not allow. It gets
  SELECT, MODIFY and CREATE rather than ALL — the write, plus what the CQL migration runner needs —
  and deliberately not ALTER or DROP.
- A search is a **link**: `GET`, flat parameters, `?attr=field:value` for taxonomy filters. Nested
  objects do not survive a query string, and a POST body would not be shareable, crawlable or
  cacheable.

## References

- PDD §11 (Search and Indexing), §5.1 (OpenSearch, `analytics_events`), §16 (`indexer`)
- PRD `SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`; PRD §12 questions 63–69
- Feature map §5 (Search & Discovery), §40 (Discovery ├ Search ├ Filters ├ Featured)
- ADR-002 (Cassandra keyspaces), ADR-003 (domain events), ADR-004 (OpenSearch indexes),
  ADR-014 (working defaults), ADR-023 (attributes), ADR-026 (the hours engine), ADR-027 (products)
