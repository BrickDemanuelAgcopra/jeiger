- [x] TASK-021 · 2026-09-10 · SRCH-1, SRCH-3, SRCH-5, BIZ-6 (data side) · PDD §11, §5.1 OpenSearch, §16 · feature map §5, §40 · 66 files, listed below · `pnpm lint typecheck` clean, 713 contracts + 2 975 API unit tests, 405 integration tests (Testcontainers), both migration chains applied locally, the reindex CLI run twice against the local stack, and every acceptance criterion asserted against a real OpenSearch cluster

  **Prompt:** P21 · **Commits:** `fbca123` chore(deps): the React 19.3.0 family, which P20 recorded as blocked, `d6c4275` feat(contracts): the search vocabulary, its query rules and the two engines in front of the index, `83ce278` feat(search): the five indexes, change-data capture, the query and its filters, `0027657` test(search): the query rules without a cluster, and the five acceptance criteria with one, `89ead6d` fix(search): two defects the live stack found, and the Cassandra grant it needed.

  **Files touched**

  - Contracts: `packages/contracts/src/search.ts` (new — `SEARCH_ENTITY_TYPES`, `SearchQuerySchema`, `SearchResultCardSchema`, `SearchFilterPanelSchema`, `attributeFieldPath`/`buildAttributeValues`, `featuredSlotMatches`/`rankFeaturedSlots`, `normaliseSearchText`, `parseAttributeParam`/`coerceAttributeFilter`/`formatAttributeParam`, `timeOfDayRanges`, the four administrator-settings schemas), `business-hours.ts` (`openingWindows` exported, `evaluateOpenState` refactored onto it), `config-keys.ts` (seven `search.*` keys), `rbac.ts` (`permission.search.read`/`.edit`, granted to the Analytics role), `domain-events.ts` (`group.updated`), `product.ts` (the stale "P21 moves this" comment amended), `index.ts`; `packages/contracts/test/search.test.ts` (new), `test/business-hours.test.ts` extended.
  - Migrations: `apps/api/src/migrations/1789001400000-CreateSearchTables.ts` (new — `search_featured_slots`, `search_query_stats`), `migrations/cql/analytics-events.ts` (new — `analytics_events` in `jeiger_analytics`), `migrations/cql/index.ts`.
  - Module: `apps/api/src/modules/search/` — `search.module.ts`, `search.constants.ts`, `search.controller.ts`, `admin-search.controller.ts`, `index/{index-settings,search-index.service,document-source.registry,search-document.types}.ts`, `cdc/search-cdc.consumer.ts`, `reindex/{reindex.service,indexer.processor,indexer.scheduler}.ts`, `query/{query-builder,search.service,result-card.presenter}.ts`, `featured/featured-slot.service.ts`, `analytics/search-analytics.service.ts`, `entities/{search-featured-slot,search-query-stat}.entity.ts`, `dto/{search,admin-search}.dto.ts`, `scripts/reindex.ts` (all new), `README.md`.
  - Analytics module (opened, one slice): `modules/analytics/{analytics.module,analytics-events.service}.ts` (new), `README.md`.
  - Business contributors: `modules/business/search/{business-search,product-search}.contributor.ts` (new); `business.module.ts`, `business.store.ts` (`scanIds`, `findManyWithPins`, `categoriesForMany`, `attributesForMany`), `products/product.store.ts` (`scanIds`, `findManyByIds`), `products/dto/product.dto.ts` (the `?tags=` defect).
  - Roots and infra: `src/indexer.ts` (a real bootstrap), `src/indexer.module.ts`, `src/env/indexer-env.module.ts` (new); `src/app.module.ts`, `src/api-worker.module.ts`, `infra/database/entity-registry.ts`, `infra/opensearch/opensearch.service.ts` (`templateNameOf`, `patternOf`), `common/decorators/query-array.decorator.ts` (new), `package.json` (`search:reindex`); **`src/worker-entrypoint.ts` deleted**.
  - Infra: `infra/local/init/cassandra/01-roles-keyspaces.cql` (the `jeiger_analytics` grants api-core needs).
  - Tests: `test/modules/search/{query-builder,result-card,indexing,search-service,featured-and-analytics,analytics-events,controllers}.test.ts` and `support/fakes.ts`, `test/modules/business/search-contributors.test.ts`, `test/integration/search.integration.test.ts`, `test/integration/search-featured-slots.integration.test.ts` (all new); `test/composition-roots.test.ts`, `test/admin-routes.e2e.test.ts`, `test/infra/cql-migrations.test.ts`, `test/modules/business/support/{fakes,product-fakes}.ts` extended; `test/worker-entrypoint.test.ts` deleted.
  - Docs: `docs/adr/ADR-028-search-indexing-and-query.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 questions 63–69.

  **Verification**

  ```
  pnpm lint        Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  pnpm typecheck   Tasks: 12 successful, 12 total
  pnpm test        Tasks: 12 successful, 12 total
                   @jeiger/contracts  32 files,   713 passed
                   @jeiger/api       177 files, 2 975 passed | 1 skipped
                   @jeiger/ui          9 files,   180 passed
                   @jeiger/config      3 files,    59 passed
  pnpm --filter api test:integration   21 files, 405 passed   (Testcontainers)
  ```

  Migrations, applied against the local stack:

  ```
  db:migrate:      Migration CreateSearchTables1789001400000 has been executed successfully.
  db:migrate:cql:  jeiger_analytics applied 0001-analytics-events.
  ```

  `\d search_featured_slots` shows the five CHECKs (including `query = lower(query)`) and the two
  scope foreign keys; `DESCRIBE TABLE jeiger_analytics.analytics_events` shows
  `PRIMARY KEY ((day, hour, event_type), ts, event_id)`.

  The reindex CLI, run twice against the local stack — identical output, and one document in each
  index (the draft listing removed, the published one written):

  ```
  search:reindex: business — 1 written, 1 removed, 0 swept (run 2026-09-10T06-11-06-261Z-bc23ca4b).
  search:reindex: product  — 1 written, 0 removed, 0 swept (run 2026-09-10T06-11-06-921Z-4d7e1a5a).
  search:reindex: group skipped — no document source in this build.
  search:reindex: event skipped — no document source in this build.
  search:reindex: people skipped — disabled in search.index_rules.
  ```

  **The five acceptance criteria**, each asserted in `test/integration/search.integration.test.ts`
  against a real OpenSearch container:

  - _Geo radius + filter combos_ — a 5 km `geo_distance` narrowing four documents to three, then the
    combination of radius + open-now + price level + a boolean attribute narrowing to one; terms and
    range attribute filters; a distance sort; and an unrated document sorting last rather than
    first. The combination is the test: a clause that silently matched everything would still pass a
    test that asked for it alone.
  - _Synonym hit_ — "tea" finds a document indexed only as "Chai House", `takeaway => takeout`
    applies one-way, and a word no rule mentions is not expanded.
  - _Typo hit_ — "cofee" finds "Coffee Bar", the exact spelling still ranks it first, and "bar" does
    not reach "The Car".
  - _Private entity excluded_ — a `searchable: false` document is absent from both a keyword search
    and a filter-only browse, **and** is asserted to still be in the index, so it is an exclusion by
    filter rather than a document that was never written.
  - _Reindex idempotent_ — two runs leave byte-identical documents; a stale one is removed; a
    change-data-capture write made _during_ the run survives the sweep; and a write made _before_ it
    that the source no longer answers for does not.

  Plus, live against the local stack with `api-core` running:
  `GET /search?lat=51.5074&lon=-0.1278&radiusKm=5&openNow=true&priceLevels=2&types=business` →
  one result, `distanceKm 0`, `openState {state: open, closesAt: 2026-09-10T23:00:00.000Z}`;
  a draft listing absent; `?attr=jacuzzi:true` a 400 naming the attribute; a radius and a viewport
  together a 400 from the shared schema; the three `/admin/search/*` routes 401 to an anonymous
  caller; and `search_query_stats` holding five rows, two of them with `zero_result_searches = 1`.

  **Notes and decisions**

  - **The seam is a registry, and the failure it prevents is silent.** `modules/search` may read no
    other module's tables, and a service in here that knew all five would also be the file every
    later prompt has to remember to edit — where forgetting costs an entity that never appears in
    search and nothing fails. `SearchDocumentRegistry` is the `DataRightsRegistry` shape; the
    consequence is the same one, and `test/composition-roots.test.ts` now sweeps four deployables.
  - **"Open now" cannot be a stored boolean, and cannot be evaluated by the query either.** Every
    listing has its own time zone. So the schedule is expanded into concrete UTC intervals and
    stored as a `date_range`, where the filter is a `term` on an instant — exact, per query, nothing
    to refresh. That needed `openingWindows` lifted out of the hours engine's private
    `openingsStartingOn`, with `evaluateOpenState` refactored onto it so there is one implementation
    of "when is this open". The contracts test asserts the substitution hour by hour across a week,
    including a DST transition. ADR-028 §2.
  - **The one piece of SQL with no test behind it was found in the self-review pass.**
    `FeaturedSlotService.liveSlots` filters the window with TypeORM's `Or(IsNull(), …)`, and a unit
    test over a fake repository cannot tell a predicate that returns every slot from one that returns
    none — on the sponsored-result path. `test/integration/search-featured-slots.integration.test.ts`
    covers it against real SQL, along with the migration's five CHECKs, the `ON DELETE SET NULL` that
    widens a slot rather than deleting an editorial decision, and the three `admin_audit` rows a
    create/update/delete leaves.
  - **The reindex sweeps rather than swapping an alias**, because a swap throws away every CDC write
    made while the new index was building. The sweep's condition is "not this run's stamp **and**
    written before this run started" — the second half is what lets it run against a live index.
    Writing the integration test for it found that my own first staging was wrong: a write made
    _before_ the run is stale by definition, so the scenario had to perform the upsert from inside
    `load`, mid-walk. Both halves are now asserted.
  - **The fourteen named business filters are not fourteen fields**, agreed with the user before
    implementation. `TAX-3` deliberately seeds attribute groups and no attributes, so hard-coding
    them would contradict a recorded decision and leave the fifteenth needing a deployment. P21
    ships the mechanism — three dynamic templates and one shared pair of functions,
    `buildAttributeValues` writing the path `attributeFieldPath` reads — and the integration suite
    demonstrates an attribute nobody has ever catalogued landing and filtering with no mapping
    change. PRD §12 question 63.
  - **`GET /products/search` stays on Postgres, against P20's stated expectation**, also agreed
    first. The Theme picker is a form control and needs read-your-writes, which an index fed by an
    at-least-once bus cannot promise. The stale comment in `product.ts` is amended rather than left.
    PRD §12 question 66.
  - **`modules/analytics` is opened with one method.** `SRCH-5` needs search analytics, PDD §5.1
    names `analytics_events`, and a `search` module writing another module's table is what CLAUDE.md
    forbids. The partition key — `((day, hour, event_type), ts, event_id)` — is the part that cannot
    be changed later, so it was chosen for the volume the table will see rather than for its one
    producer. P89 builds the ingestion API, the rollups and the erasure contributor.
  - **Two defects the tests could not see, both found by running the thing.** `?types=business`
    was a 400, because a query string has no arrays and a single value arrives as a string — seven
    filters affected, and `ProductSearchQueryDto.tags` had the same defect since P20; `QueryArray` in
    `common/decorators` fixes both. And every `analytics_events` row was written with a **null
    payload**: the Cassandra driver encodes whichever of `Map` and plain object
    `clientOptions.encoding.map` names, the default being the object, so a `Map` is silently null
    with no error anywhere. `analytics-events.test.ts` now pins the shape.
  - **`jeiger_api` could not write `jeiger_analytics`.** The local grants gave that keyspace to the
    worker and none to api-core, which was right when only roll-ups touched it; from P21 the request
    path produces events. It now has SELECT, MODIFY and CREATE — the write, plus what the CQL
    migration runner needs — and deliberately not ALTER or DROP.
  - **`worker-entrypoint.ts` is deleted.** `indexer` was the last of the three PDD §16 roles using
    it, and every image in `images.json` that runs Node now has a real Nest graph.
  - **P20's React upgrade was not blocked.** `pnpm add` alone does not rebuild pnpm's hoist layout,
    so `lucide-react`'s `.d.ts` could not resolve `react`'s types and `skipLibCheck` hid the error;
    and `tsc --noEmit` replayed diagnostics from `tsconfig.test.tsbuildinfo`. With
    `pnpm install --force` and the build-info cleared, the whole family moves to 19.3.0 and
    `pnpm outdated -r` reports nothing.
  - **Deferred by design, and named where they are deferred:** ranking weights and semantic search
    are `SRCH-4`/`SRCH-2` and P83 (`search.vector` is the switch, off, with no dimension —
    `index-template.runner.ts`'s recorded position); the ads auction behind sponsored slots is P79
    (editorial slots ship); `rating`/`reviewCount` are indexed and unfilled until P22; `group`,
    `event` and `people` have mappings and CDC subscriptions and no source until P42, P43 and P65.
    PRD §12 questions 63–69.
  - **`pnpm audit` reports `1 low | 2 moderate | 5 high (2 ignored)`, and every _high_ advisory is
    `multer`.** They are transitive through `@nestjs/platform-express`, and this task added no
    dependency to `apps/api` — the only change was the React devDependencies in the two UI packages.
    Unchanged since P19 recorded it; the fix is a Nest platform bump rather than anything a feature
    prompt can do. The two moderates are `adm-zip` and `uuid`, also transitive and also pre-existing.
  - **`pnpm format:check` fails on the same pre-existing files**, as P14 and P17–P20 recorded. Every
    code and doc file this task touched is Prettier-clean, checked explicitly.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
