- [x] TASK-022 · 2026-09-10 · COL-1, REV-1 (touching HOME-3, BIZ-6, SRCH-1, MED-1, TS-1, AUTH-1, AUTH-6, CFG-1, NOT-1) · PDD §4 `content`, §5.1, §5.2 · feature map §16, §18, §32 · 98 files, listed below · `pnpm lint typecheck test` clean (759 contracts + 3 150 API unit tests), 450 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch, the migration applied to the local stack, and every route exercised by hand against a running `api-core` — which is what found the third of the three defects below

  **Prompt:** P22 · **Commits:** `51c9e3a` chore(deps), `6f01bac` feat(contracts), `d4f7364` feat(content), `3a0076a` test(content), `9875954` docs(adr,prd,tasks).

  **What shipped**

  `modules/content` had one of PDD §4's four areas since P17 (media). This adds
  the middle two, and closes three holes that were waiting on them by name:
  `ProductActionService` recorded a `wishlist` and a `rate` and performed
  neither; `BusinessSearchContributor` wrote `rating: null, reviewCount: 0` into
  every document; and `MEDIA_OWNER_TYPES`' `review` entry had denied every
  upload since P17 because nobody claimed it.

  - **Collections (`COL-1`)** — the two defaults each account gets exactly one
    of, custom collections with notes, three visibilities, a share link minted
    rather than derived and revoked by nulling, collaborative invite/accept/
    remove, follows, reports, and the featured/city/Explore Weekly editorial
    slots the CMS reads.
  - **Reviews (`REV-1`)** — one per person per entity across business, product,
    event and group; a rating that may stand without words; four sorts, filters,
    helpful votes, owner public/private replies, reports, the "what people liked
    / went wrong" tags, a materialised aggregate rebuilt in the same transaction
    as every write that moves it, and the moderation queue.
  - **Two seams**: `ContentSubjectRegistry` (is it visible, may this person act
    as its owner) which `modules/business` registers `business` and `product`
    into; and two narrow exported ports — `REVIEW_AGGREGATE_LOOKUP`, which fills
    the two search fields P21 shipped empty, and `CONTENT_QUICK_ACTIONS`, through
    which P20's card actions now persist.
  - **`user.registered`**, the one event name no design document states, which is
    what makes "default collections created on registration" true for an account
    that never opens the tab.

  **Files touched**

  - **Contracts (8):** `collections.ts`, `reviews.ts` (new); `config-keys.ts`
    (+20 keys), `content-catalogs.ts` (+2 catalogues), `domain-events.ts` (+3
    events), `notification-templates.ts` (+1 key, 2 filled), `search.ts`
    (`isSearchEntityType`), `index.ts`; tests `collections.test.ts`,
    `reviews.test.ts` (new), `content-catalogs.test.ts`,
    `notification-templates.test.ts`.
  - **Migration (1):** `1789001500000-CreateCollectionsAndReviews.ts` — twelve
    tables, eleven numbered properties.
  - **`modules/content` (28):** `subjects/content-subject.registry.ts`;
    `collections/` (5 entities, store, service, events, defaults service,
    data-rights contributor, 2 controllers, dto); `reviews/` (5 entities, store,
    service, aggregate service + port, events, data-rights contributor, media
    owner contributor, 2 controllers, dto); `quick-actions.{port,service}.ts`;
    `content.module.ts`, `README.md`.
  - **Wiring (11):** `modules/business/content/business-subject.contributor.ts`
    (new), `business.module.ts`, `products/product-action.service.ts`,
    `products/products.controller.ts`, `search/{business,product}-search.contributor.ts`,
    `modules/identity/identity.events.ts` (new) + `registration.service.ts`,
    `phone.service.ts`, `oauth/oauth.service.ts`, `identity.module.ts`,
    `modules/search/cdc/search-cdc.consumer.ts`,
    `infra/database/entity-registry.ts`,
    `modules/notification/seed/content-copy.ts` (new) +
    `notification-template-defaults.ts`.
  - **Fix (1):** `modules/content/media/gallery.controller.ts` — see below.
  - **Tests (12):** `test/modules/content/{collections,reviews,content-registries,content.controllers}.test.ts`
    and `support/content-fakes.ts` (new); `test/modules/business/content-subjects.test.ts`
    (new); `test/modules/identity/identity-events.test.ts` (new);
    `test/integration/content.integration.test.ts` (new); plus
    `product-actions.test.ts`, `search-contributors.test.ts`,
    `media.handlers.test.ts`, `search/indexing.test.ts`,
    `notification/seed-and-dto.test.ts`, `admin-routes.e2e.test.ts`, and four
    identity test files whose constructors gained the new collaborator.
  - **Docs (4):** `docs/adr/ADR-029-collections-and-reviews.md` (new),
    `docs/JEIGER_PRD.md` (§12 questions 70–78), both task files.
  - **Dependencies (4):** the six patch upgrades `pnpm outdated` reported.

  **Verification**

  ```
  pnpm lint      → 10 tasks, 0 warnings, 0 errors
  pnpm typecheck → 12 tasks, clean
  pnpm test      → @jeiger/contracts  34 files,   759 tests
                   @jeiger/api       183 files, 3 150 tests (1 skipped)
                   @jeiger/config      3 files,    59 tests
                   @jeiger/ui          9 files,   180 tests
                   @jeiger/ui-native  10 suites,  309 tests
  pnpm --filter api test:integration → 22 files, 450 tests
  ```

  The migration against the local stack:

  ```
  db:migrate: 15 migrations are already loaded in the database.
  db:migrate: 16 migrations were found in the source code.
  db:migrate: Migration CreateCollectionsAndReviews1789001500000 has been executed successfully.
  db:migrate: applied CreateCollectionsAndReviews1789001500000
  ```

  **The four acceptance criteria.**

  - _Default collections created on registration_ — asserted three ways.
    `collections.test.ts` drives `CollectionDefaultsService.onUserRegistered`
    and redelivers it twice; `content.integration.test.ts` proves the partial
    unique index refuses a second Wishlist outright; and live, registering
    through `POST /auth/register` and reading the table **before any API call
    touched collections** showed both rows already there:

    ```
     want_to_go | Want to go | private |
     wishlist   | Wishlist   | private |
    ```

  - _Collaborative permissions_ — the table in `CollectionService`'s header, row
    by row, plus both directions of "remove a collaborator" and the 404 a
    stranger gets. Live, with two accounts: invite → `204`; the invitee reads the
    private collection (`200`) and cannot add to it (`403`); accepts (`204`),
    adds (`200`), and still cannot rename it (`403`).
  - _Aggregate hidden below threshold_ — a property test over the whole range in
    `packages/contracts/test/reviews.test.ts` (`displayed` iff
    `count ≥ max(threshold, 1)`, the count always honest, the average present
    exactly when displayed), and in `apps/api` that `ReviewAggregateService`
    applies it on **both** the single and the batched path and exposes no method
    that answers a raw average. Live: `GET /reviews/product/…/summary` on a
    product with one review →
    `{"rating":null,"reviewCount":1,"displayed":false}`.
  - _Owner reply permissions_ — who may reply, in which audience, how many times,
    and that a private reply reaches its author and the reviewer and neither a
    third party nor a logged-out reader.

  Plus, live against the local stack: the masonry `wishlist` tap landing in the
  Wishlist collection and `GET /collections/saved` finding it; the `rate` tap
  becoming a review and `review_aggregates` holding `{1, 4, {0,0,0,1,0}}`;
  editing that rating-only review to add words leaving **one** row at rating 5;
  a four-character review refused with "A written review is at least 20
  characters"; a review of a **draft** listing answering `404` and not `403`; a
  rating of 9 refused against `review.rating_scale_max`; `?minRating=4&maxRating=2`
  a 400 from the shared schema; a private collection `404` to an anonymous
  caller, `200` through its share link, and `404` again by id — then `404` on the
  old link after a revoke; deleting a default collection `403`; `/admin/reviews`
  and `/admin/collections/editorial` `401` anonymous and `403` to a signed-in
  consumer; and the collaboration invitation enqueued under
  `jeiger:bull:notification:notif-collection-invite-<collection>-<invitee>`.

  **Notes and decisions**

  - **One review per person per entity, and a rating may stand without words** —
    both taken with the user before implementation. The first makes the average
    an average over _people_ and gives `HOME-3`'s `rate` action somewhere to
    land; the second is what keeps the masonry star from being a dead icon, and
    it is the option PRD §12 q62 already implied by refusing two averages of one
    thing. `review.min_length`'s catalogue description was narrowed to say it
    applies only to text. ADR-029 §1, §2.
  - **The threshold is a function, and there is no way round it.**
    `visibleAggregate()` lives in `@jeiger/contracts` so the API and both clients
    reach the same answer, and `ReviewAggregateService` has **no method that
    answers a raw average** — which is what makes "hidden below threshold"
    impossible to skip rather than merely documented. A unit test asserts the
    class's whole method list for exactly that reason.
  - **The aggregate is rebuilt, never incremented.** One statement with a
    `generate_series` and a `LEFT JOIN LATERAL`, inside the transaction that
    moved the review. An increment is wrong the first time a transaction retries
    or a moderator removes a review — and wrong with nothing left to compare
    against. It is the opposite trade from `product_stats`'s debounced job, and
    deliberately: that one is a counter nobody reads for correctness, this is a
    rating a business complains about within the hour.
  - **`ContentSubjectRegistry` is not `MediaOwnerRegistry`**, though today they
    would answer identically for `business` and `product`. They ask different
    questions that happen to share an answer — "who may upload a photo" is
    content management, "who may reply to a review" is reputation — and one
    registry would mean the reply permission changing silently with the upload
    one the day a deployment separated them. ADR-029 §5.
  - **`CONTENT_QUICK_ACTIONS` is a synchronous port rather than an event**, and
    CLAUDE.md allows either. What decides it is that both operations can
    _refuse_: a wishlist tap that silently hit a limit leaves a filled heart on a
    card that was never saved. The effect runs **before** the Cassandra log, so a
    refused action is not counted as a tap.
  - **`user.registered` is a new event name no design document writes down**, and
    it is recorded as PRD §12 question 75 rather than slipped in. It is the only
    mechanism CLAUDE.md leaves for the acceptance criterion, it is published
    after each of the three creation transactions commits, and a source sweep
    asserts all three call it — so a fourth path cannot quietly skip it. The
    lazy insert on every read ships **beside** it, because an at-least-once bus
    is also an at-eventually one.
  - **Three defects the self-review found, and none had a test that could see
    it.** The first was mine and structural: `ReviewQuerySchema` carried a
    `cursor` field nothing read, with `ReviewService.list` pinned to
    `offset = 0` — a field a client could send that did nothing, on a list that
    could therefore never go past its first page. It is offset-paged now, with
    `total` beside the items, which is what `ReviewStore`'s header already
    argued for over a cursor. Verified live: page 1 of `?sort=highest&limit=1`
    is the five-star, page 2 at `offset=1` is the two-star, and `?offset=-1` is
    a 400. ADR-029 §11.
    The other two:
    The first: `collection_editorial_slots.location_id` was `ON DELETE SET NULL`
    like every other `location_id` in the schema, which fights the check that a
    `city` slot names a city — so deleting a _city_ failed outright, an editorial
    pin blocking a geography edit. Found by the integration suite; now `CASCADE`,
    which is also the better rule (widening a city pick to the whole platform is
    a promotion nobody chose). PRD §12 question 77.
    The second is **pre-existing and P17's**: `GalleryController.list` carried
    `@Public()` _and_ `@CurrentUser()`, and that decorator throws a 401 when
    `request.user` is absent — so every anonymous read of a business's photos had
    been a 401 since P17, while the controller's own header said the opposite. I
    hit the same trap writing the public collection and review reads, went
    looking, and confirmed it live (`anonymous → 401`, `signed-in → 200`). Fixed
    to `@Req()`, verified live again (`anonymous → 200`), with a regression test
    that passes a request carrying no user.
  - **Route declaration order is load-bearing on `/reviews`.**
    `POST /reviews/:reviewId/helpful` and `POST /reviews/:entityType/:entityId`
    are both two segments, so the literal-suffixed ones are declared first and a
    test asserts the order — reversed, a vote is read as a review of an entity
    whose type is a uuid, which is a 400 that looks like a client bug.
  - **Nobody is notified of a new review yet, and that is a `notification_log`
    row rather than silence.** `ContentSubjectRegistry` answers _whether_ a
    principal may act as an owner and cannot enumerate who they are; asking it to
    would mean `modules/content` holding every module's team model. P44 owns the
    fan-out. PRD §12 question 74.
  - **Deferred by design, and named where it is deferred:** `REV-2`'s
    recommendation and Review of the Day are P85's (`recommended` defaults true
    and nothing sets it false, so P85 changes a service and not a schema); the
    feedback vocabulary is two `CONTENT_CATALOGS` shipped **empty**; ranking is
    P83's; `COL-2`'s gift registry is P76's and finds the Wishlist by `kind`;
    `group` and `event` become reviewable when P42 and P43 register one
    contributor each, and until then are a 404 rather than a row nothing can
    answer for.
  - **`pnpm audit` reports `1 low | 2 moderate | 5 high (2 ignored)`, unchanged
    since P19 recorded it.** Every _high_ advisory is `multer`, transitive
    through `@nestjs/platform-express`; this task added no dependency to
    `apps/api`. The fix is a Nest platform bump rather than anything a feature
    prompt can do.
  - **`pnpm format:check` fails on the same pre-existing files**, as P14 and
    P17–P21 recorded. Every code and doc file this task touched is Prettier-clean,
    checked explicitly.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and
    succeeds. Unchanged since TASK-001.
