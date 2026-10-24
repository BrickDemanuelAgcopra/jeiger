- [x] TASK-023 · 2026-09-10 · HOME-1, HOME-2, HOME-3 (availability), HOME-4, HOME-7 (touching BIZ-3, MED-1, PLAN-2, FLAG-1, CFG-1, AUTH-6, EVT-1) · PDD §7, §5.2 `events`, §6, §21 `masonry_featured_ratio` · feature map §6, §40 · 61 files, listed below · `pnpm lint typecheck test` clean (806 contracts + 3 255 API unit tests), 476 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch, the migration applied to the local stack, the whole 900-card feed walked by hand against a running `api-core`, and a k6 run recorded in `docs/perf/masonry-baseline.md`

  **Prompt:** P23 · **Commits:** `63485e9` chore(deps): mjml 5.4.1, `fb5f8e0` feat(contracts): the masonry vocabulary and its three rules, `e299323` feat(api): the three seams the masonry needs, `fc2d591` feat(feed): the masonry and the `/admin/feed` console, `7bdf2af` feat(event): `event_drafts`, `2c7cc93` test(feed): the three acceptance criteria, `c666c17` refactor(notification): drop the moved deep-link helper, `6edbd50` docs(adr,prd,perf,tasks).

  **Files touched**

  - Contracts: `packages/contracts/src/feed.ts` (new — `MasonryWeightsSchema`, `MasonryCandidate`, `masonryTerms`, `scoreMasonryCandidate`, `shuffleRank`, `rankMasonryCandidates`, `arrangeMasonry`, `masonrySeedKey`, `MasonryCursorSchema`, `MasonryCardSchema`, `MasonryPageSchema`, `MasonryColumnLadderSchema`, `FeedRulesSchema`, `FeedSectionSchema`), `deep-links.ts` (new — moved from `apps/api`), `config-keys.ts` (eight `feed.*` keys), `rbac.ts` (`permission.feed.read`/`.edit`), `event.ts` (`EVENT_DRAFT_TYPES`, `EVENT_DRAFT_FEATURE_KEYS`, `EventDraftSchema`, `EventDraftWriteSchema`), `index.ts`; `packages/contracts/test/feed.test.ts`, `deep-links.test.ts` (both new).
  - Migration: `apps/api/src/migrations/1789001600000-CreateEventDrafts.ts` (new — `event_drafts`, five properties).
  - Feed module: `apps/api/src/modules/feed/` — `feed.module.ts`, `masonry.service.ts`, `masonry-seed.service.ts`, `feed-order.cache.ts`, `feed-rules.service.ts`, `feed-section.registry.ts`, `feed.presenter.ts`, `feed.constants.ts`, `masonry.controller.ts`, `admin-feed.controller.ts`, `dto/feed.dto.ts`, `dto/admin-feed.dto.ts`, `README.md` (all new). **No entity, no store, no migration** — the masonry owns a ranking, not a table.
  - Event module: `apps/api/src/modules/event/` — `event.module.ts`, `entities/event-draft.entity.ts`, `drafts/event-draft.store.ts`, `drafts/event-draft.service.ts`, `drafts/event-drafts.controller.ts`, `drafts/event-draft-data-rights.contributor.ts`, `drafts/dto/event-draft.dto.ts`, `README.md` (all new).
  - Cross-module: `modules/business/products/product-feed.port.ts` + `product-feed.source.ts` (new), `business.module.ts` (`@Global()`, provides and exports `PRODUCT_FEED`); `modules/content/media/media-cards.port.ts` (new), `gallery.service.ts` (`cardsFor`), `content.module.ts` (`MEDIA_CARDS`); `modules/entitlement/can/requires.decorator.ts` + `requires.guard.ts` (the selector form); `modules/geo/resolve/geo-context.middleware.ts` (coordinates); `modules/notification/processors/dispatch.processor.ts` (imports from contracts); `modules/notification/pipeline/deep-links.ts` (deleted).
  - Wiring: `src/app.module.ts`, `src/api-worker.module.ts`, `src/infra/database/entity-registry.ts`.
  - Tests: `test/modules/feed/{masonry.service,feed-seed-and-order,feed.controllers,feed-section.registry}.test.ts`, `test/modules/feed/support/feed-fakes.ts`, `test/modules/event/event-drafts.test.ts`, `test/modules/entitlement/requires-selector.test.ts` (all new); `test/integration/masonry.integration.test.ts` (new); `test/admin-routes.e2e.test.ts` and `test/modules/notification/pipeline.test.ts` extended.
  - Perf: `apps/api/test/load/masonry-pagination.k6.js`, `docs/perf/masonry-baseline.md` (both new).
  - Docs: `docs/adr/ADR-030-masonry-feed-and-drafts.md` (new), `docs/adr/README.md` (ADR-029 was also missing; added), `docs/JEIGER_PRD.md` §12 question 11 closed and questions 79–83 added.

  **Verification**

  ```
  pnpm lint        Tasks: 10 successful, 10 total
  pnpm typecheck   Tasks: 12 successful, 12 total
  pnpm test        Tasks: 12 successful, 12 total
                   @jeiger/contracts  36 files,   806 passed
                   @jeiger/api       189 files, 3 255 passed | 1 skipped
                   @jeiger/ui          9 files,   180 passed
                   @jeiger/config      3 files,    59 passed
  pnpm --filter api test:integration   23 files, 476 passed   (Testcontainers)
  ```

  Migration, applied against the local stack:

  ```
  db:migrate: applied CreateEventDrafts1789001600000
  ```

  `\d event_drafts` shows the partial unique index
  `event_drafts_open_unique … WHERE converted_event_id IS NULL` and all three CHECKs, including
  `cardinality(theme_product_ids) >= 1` — see the defect below.

  **The four acceptance criteria**

  - _Determinism (same seed → same order)_ — `packages/contracts/test/feed.test.ts` (identical order
    for one seed, a different order for another over the same _set_, and an order that does not
    depend on the order the candidates arrived in); `masonry.service.test.ts` (the same order after
    the ordering cache is cleared, which is the stronger claim: the cache is an optimisation, not the
    source of truth for pagination); `masonry.integration.test.ts` (all three against real PostgreSQL
    and Redis, plus one seed per region per day under PDD §7's key).
  - _Adjacency_ — the contracts suite proves zero same-business neighbours, a featured gap ≥ the
    ratio, that the arrangement is a **permutation**, and the relaxation order when both rules cannot
    hold (a two-featured-one-business pool, and an over-supplied region where the ratio is honoured
    while organic cards last and then gives). The service and integration suites prove both rules
    **across a page boundary**, which an ordering built per page cannot.
  - _Cursor continuity_ — `masonry.service.test.ts` walks three pages to 60 distinct cards with
    `hasMore` false at the end and a card dropped at hydration neither skipped nor repeated;
    `masonry.integration.test.ts` walks the same against real stores; `positionAfter` restarts on a
    missing product and on a changed score. By hand against a running `api-core`: **45 pages, 900
    cards, 900 distinct, 0 same-business neighbours, tightest featured gap exactly 6**.
  - _k6 baseline_ — `docs/perf/masonry-baseline.md`: 6 195 requests, 0 failures, 100% cursor
    resolution, first page p95 36.4 ms, next page p95 36.1 ms, and the cold ranking measured on its
    own at 8–13 ms over a warm page for a saturated 900-product region.

  **Notes and decisions**

  - **`feed.masonry_weights` is the one ranking-weights key in the catalogue with a default, agreed
    with the user before implementation.** `ranking.weights`, `recommendation.weights` and
    `ads.weights` are all in `CONFIG_KEYS_WITHOUT_DEFAULT`. This one ships
    `{featured: 1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0}` because `HOME-1`
    states the shipped ordering in full — "ordered featured → random across businesses" — and with
    only the featured term weighted that is exactly what the formula produces. The four zeros are the
    rest of the argument. The alternative (no default) would 500 the P0 home page on a fresh install.
    ADR-030 §2, PRD §12 question 79.
  - **Every term is normalised to [0,1] before it is weighted.** PDD §7 writes the formula in raw
    units, and an age in hours, a distance in kilometres, a pixel count and a raw event count are not
    comparable: weighted as written, `w_engagement` would do the work of all five on any product with
    more than a handful of likes. Normalising is a reading of the formula rather than a change to it.
  - **The ordering is built whole and cached; a page is a slice of it.** Not an optimisation: both
    spacing rules are properties of a _sequence_, so arranged per page 1-in-6 becomes 1-in-6-per-page
    and the last card of one page sits beside the first of the next from the same shop. It also
    avoids the alternative — keyset pagination over a computed score means the score is computed in
    SQL, so the formula would live beside the tables and the pure version in `@jeiger/contracts`
    would be a second implementation kept honest by a conformance test. ADR-030 §3.
  - **A defect the integration suite found and no unit test could.** The "at least one theme"
    constraint was first written `array_length(theme_product_ids, 1) >= 1`. `array_length` on an
    empty array is **`NULL`**, not `0`, and a `CHECK` treats `NULL` as satisfied — so it accepted
    every empty array while reading correct. `cardinality` answers `0`. Verified against the live
    database both ways, before and after. The migration is unreleased, so it was corrected in place
    rather than amended by a follow-up.
  - **A claim in this task's own port documentation was wrong, and the integration suite corrected
    it.** The §40 featured console was described as existing to surface "a featured product that is
    not live". P20's `products_featured_check` (`NOT featured OR status = 'active'`) makes that row
    impossible — paid placement cannot point at a 404 — so the query needs no status filter for a
    different reason than the one written down. The test now asserts the constraint instead.
  - **`@Requires` gained a validated selector, agreed with the user before implementation.**
    `POST /events/drafts` gates on `event.create.meetup` _or_ `event.create.date` by body. Two routes
    would deviate from the body PDD §7 step 5 writes; a `can()` call inside the service would put the
    pipeline where CLAUDE.md's rule and P35's sweep cannot see it. Every key is still validated at
    decoration time, and a selector answering outside its own `anyOf` **throws** rather than
    refusing — that is a broken route, not a refused user.
  - **`BusinessModule` became `@Global()`**, which its own P19 header anticipated ("nothing else in
    the graph injects anything from here _yet_"). Not for convenience: `forRoot` builds a fresh
    `DynamicModule` per call, so a second `forRoot()` in an importing module would instantiate a
    second `@Processor('product-stats')` and a second set of registry contributors.
  - **`GeoContextMiddleware` now carries the edge's coordinates**, which `IpGeolocationService`
    already resolved and was discarding. The alternative was a `LocationResolver.resolve()` per feed
    request — two PostGIS queries on the platform's busiest read path for a value the edge had
    supplied. They are a _ranking_ signal: neither context builder reads them.
  - **The first two k6 runs measured the rate limiter, not the feed** — 99.7% 429s and a first-page
    p95 of _zero_, which looks like a spectacular result. ADR-014 forbids loosening a throttle bucket
    from config, so the script gives each virtual user its own `X-Forwarded-For` (the tracker, since
    `bootstrap.ts` sets `trust proxy`), which makes 20 VUs 20 readers rather than one machine. It now
    `fail()`s with that in words on a 429, and with a different message on a 403.
  - **`--network host` does not reach the host loopback on Docker Desktop**, and the run reports 100%
    failures at zero milliseconds rather than a connection error. Both the script and the baseline
    record `host.docker.internal` as the form that works.
  - **ADR-029 was missing from `docs/adr/README.md`** — a P22 oversight, added here.
  - **Deferred by design, and named where they are deferred:** `gift` is P76's payment flow (the card
    reports its `can()` decision, which is how the upsell renders), `HOME-6`'s dashboards are P89,
    the CMS hero and sections are P90 through `FeedSectionRegistry`, and converting a draft into an
    event is P43 — `modules/event/README.md` records exactly what it inherits. PRD §12 questions
    79–83.
  - `pnpm audit` reports the same 5 high advisories, all `multer`, transitive through
    `@nestjs/platform-express`; unchanged since P19 recorded them, and this task added no dependency
    but a patch bump.
  - **`pnpm format:check` still fails on the same pre-existing files P14 and P17–P20 recorded, and
    this task's own files were among them until they were fixed.** Checked explicitly rather than
    asserted: `prettier --list-different` over all 60 changed files named 23, of which exactly one —
    `modules/content/media/gallery.service.ts` — was already on the pre-existing list at `67f7630`.
    The other 22 were this task's and were formatted; lint, typecheck and the full unit and
    integration suites were re-run afterwards and are unchanged.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
