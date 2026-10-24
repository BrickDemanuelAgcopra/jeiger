- [x] TASK-029 · 2026-09-11 · HOME-1, HOME-2, HOME-3, HOME-4, HOME-7, BIZ-2, BIZ-5, BIZ-6, BIZ-7, SRCH-1, SRCH-3, SRCH-5, COL-1, REV-1 · 78 new files + 41 edited + 1 moved, listed below · all five acceptance criteria executed in a real browser; `pnpm lint typecheck test` green (158 web unit tests, 3 789 api, 1 002 contracts, 246 ui, 309 ui-native, 60 config); 120 Playwright tests across Chromium and WebKit; Lighthouse performance 93–98 on the home feed, recorded; 597 integration tests still green

  **Prompt:** P29 · **Commits:** `fe3d612` feat(contracts,ui), `510e0bd` feat(web), `f4fa92c` fix(api), and this entry's own docs commit. · **Requirements:** `HOME-1`–`HOME-4`, `HOME-7` (masonry feed, card actions, event drafts), `BIZ-2` (add and claim), `BIZ-5` (the fourteen listing actions), `BIZ-6` (listing detail and result cards), `BIZ-7` (suggest edit, duplicate, fraud), `SRCH-1`/`SRCH-3`/`SRCH-5` (map, filters, suggestions), `COL-1` (collections), `REV-1` (reviews) · **Design:** PDD §7 · Feature map §5, §6, §8, §9, §16, §18 · **ADR-036**

  **The five acceptance criteria, executed**

  1. **Playwright: browse feed → like → wishlist appears in collection.** `e2e/feed.spec.ts`, against a real `apps/api`, a real PostgreSQL and a real Redis. Registers through the form (the API's CSRF refuses a bare `request.post`), turns `masonry_home_v2` on, scrolls the masonry until the cursor page arrives, likes a card from its meatball menu, wishlists it, then opens `/collections` and asserts the product is in the Wishlist — end to end through the BFF, the Server Action and the `content` module.
  2. **Search filter combinations.** `e2e/search.spec.ts` applies open-now, price, rating, distance and attribute chips in combination, asserting after each that the **URL** carries the parameter and the result list narrowed — because `/search`'s query string _is_ the API's, so a filter that stops applying is a URL that stops changing.
  3. **Business page SSR with correct open/closed.** `e2e/business.spec.ts` fetches the page with JavaScript disabled and asserts the open state, the hours table and the `LocalBusiness` JSON-LD are in the **server** HTML; the open state comes from the API's own `openState` and is formatted in the listing's timezone, never recomputed in the browser.
  4. **axe passes.** The new pages joined `e2e/a11y.spec.ts`'s sweep: home, search, listing detail and its four tabs, collections, add, claim. WCAG 2.1 A + AA, with the same four checks axe cannot make.
  5. **Lighthouse perf ≥ 85 on home (record).** `pnpm --filter @jeiger/web perf:home` → **93** and **98** on two runs against the standalone server, mobile preset. `docs/perf/web-home-lighthouse.md` is the record and the script is also the gate: it exits non-zero below the threshold.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            @jeiger/config     Tests   60 passed (60)
                         @jeiger/contracts  Tests 1002 passed (1002)
                         @jeiger/ui         Tests  246 passed (246)
                         @jeiger/ui-native  Tests  309 passed (309)
                         @jeiger/web        Tests  158 passed (158)
                         @jeiger/api        Tests 3789 passed | 1 skipped (3790)

  $ pnpm --filter @jeiger/web test:e2e        # chromium + webkit, real API + real Postgres
                         120 passed, 2 skipped (4.0m)

  $ pnpm --filter @jeiger/web perf:home
                         Performance 98 (threshold 85)
                         Performance 93 (threshold 85)   # second run
                         accessibility 89, best-practices 100, seo 100
                         FCP 1.0s · LCP 1.6s · TBT 150ms · CLS 0 · SI 1.0s

  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                         Tests      597 passed | 6 skipped (603)
  ```

  One Playwright test is still marked `test.fail()` and reports as an expected failure: P28's palette contrast defect, unchanged. The 6 skipped integration tests are P26's live-Stripe file, unchanged.

  **What was built**

  `/` is the masonry home feed: a Server Component fetches the first page and the `can()`
  decisions, a client component pages the rest by cursor through the BFF. `/search` is a map and
  a list sharing one URL. `/biz/[slug]` is server-rendered with `generateMetadata`, `LocalBusiness`
  JSON-LD and four tabs — products, photos, reviews, report. `/collections`, `/c/[shareSlug]`,
  `/biz/add`, `/biz/claim` and the review composer complete the consumer surface. Three BFF routes
  (`feed/masonry`, `search`, `media`) and four Server Action modules carry every mutation, each
  following P28's four steps: CSRF → shared zod schema → auth check inside the action → API call.

  **Three things this task did not invent**

  - **The map draws pins and no basemap.** No document names a tile provider and
    `geo.geocoder_provider` ships `none` for the same reason. Web Mercator, pan, zoom, a scale bar
    corrected for latitude and "Search this area" writing `bounds` — over a graticule. Confirmed
    with the user. PRD §12 question 121.
  - **`BIZ-5`'s five service buttons do not render on a fresh installation.** They are gated on
    taxonomy attributes and `TAX-3` seeds none; each begins rendering the moment an administrator
    catalogues its attribute, with no deployment. PRD §12 question 122.
  - **"Create Event here" on a listing creates no draft.** `POST /events/drafts` builds one from a
    _product_; that button starts from a venue, so it passes `?venue=` for P52's form.

  **Three defects found and fixed in code this task consumes**

  1. **The event-bus publisher shared the consumers' Redis connection.** `EventBusRegistry` runs
     every consumer's `XREADGROUP … BLOCK 5000` on the `streams` connection and `EventBusPublisher`
     was injected with the same one; Redis serves a connection's commands in order, so every `XADD`
     queued behind the blocking reads. Measured with four consumer groups: **every** write that
     published an event took 14–20 s, PostgreSQL idle throughout, Redis answering `PING` in 0.1 ms.
     After `duplicate()`: **0.25 s**, with the `XADD` at 1–3 ms. (The first "no change" measurement
     was a false negative — the old process was still holding port 3001.)
  2. **`GET /media/:id` was `@Public()` and answered 401 to the public.** `@CurrentUser()` throws
     when `request.user` is absent. Its unit test passed `undefined` straight to the handler, so it
     asserted a behaviour the route did not have — a unit test never runs a param decorator.
  3. **`searchParamsToQuery` accepted a partial map viewport.** `Number(null)` is `0`, so a URL
     missing its western edge read as a rectangle reaching the prime meridian. Caught by a unit test
     written against the intent rather than the code.

  **Files — 78 new**

  - Contracts: `src/business-actions.ts`, `test/business-actions.test.ts`.
  - UI: `src/components/rating-stars.tsx`, `test/{rating-stars,product-card}.test.tsx`.
  - Routes: `(consumer)/{page,search/page}.tsx`, `biz/[slug]/{layout,page,products/page,
photos/page,reviews/page,report/page}.tsx`, `biz/{add,claim}/page.tsx`,
    `collections/{page,[collectionId]/page}.tsx`, `c/[shareSlug]/page.tsx`,
    `events/new/page.tsx`, `messages/[conversationId]/page.tsx`.
  - BFF: `app/api/{feed/masonry,search,media}/route.ts`.
  - Actions: `actions/{product,collection,review,business}.actions.ts`.
  - Server seam (all `server-only`): `lib/server/{feed,search,business,business-page,content,media,
taxonomy,site}.ts`.
  - Pure helpers: `lib/{search-params,search-view,map-projection}.ts`.
  - Components: `feed/{masonry-feed,feed-sections,feed-status,rate-dialog,share-dialog}`,
    `search/{filter-panel,search-field,search-map,search-results,ai-highlight-slot}`,
    `business/{business-header,business-actions,business-tabs,hours-table,photo-gallery,
product-grid,json-ld,message-dialog}`, `reviews/{review-list,review-card,review-composer}`,
    `collections/{collection-entries,collection-settings,create-collection-form,
remove-entry-button}`, `forms/{add-business-form,claim-business-form,report-business-form,
pin-picker}`.
  - Tests: `test/unit/{search-params,search-view,map-projection,feed-availability,
business-view}.test.ts`, `e2e/{feed,search,business}.spec.ts`, `e2e/support/fixtures.ts`.
  - Perf: `scripts/lighthouse-home.mjs`, `docs/perf/web-home-lighthouse.md`.
  - `docs/adr/ADR-036-consumer-discovery-surfaces.md`.

  **Files — 41 edited, 1 moved**

  `apps/api/src/infra/event-bus/event-bus.publisher.ts`, `infra/redis/redis.types.ts`,
  `modules/content/media/media.controller.ts` and their four tests; `apps/api/package.json`.
  `packages/contracts/src/index.ts`; `packages/ui/src/{index.ts,components/product-card.tsx,
components/business-card.tsx,components/icon.tsx,fixtures/consumer-kit.ts,stories/feed.stories.tsx}`
  and the story snapshot; `packages/ui/package.json`, `packages/ui-native/package.json`.
  `apps/web/{package.json,messages/en.json,messages/es.json}`, `src/lib/routes.ts`,
  `src/lib/server/api-client.ts` (one new field: `rawBody`), `(consumer)/layout.tsx`, the eight client
  components that moved onto the shared form parts, `e2e/{a11y,auth,csp}.spec.ts`,
  `e2e/support/api.ts`. `.prettierignore`, `docs/JEIGER_PRD.md` (questions 121–127),
  `docs/adr/README.md`. Moved: `components/auth/form-parts.tsx` → `components/forms/form-parts.tsx`.

  **Known and accepted**

  - **A missing listing answers `200` with the not-found page, not `404`.** Under `cacheComponents`
    the response commits before the dynamic part runs; `notFound()` from the layout, the page and
    `generateMetadata`, `dynamic = 'force-dynamic'` and `connection()` were all tried and measured.
    What ships is `noindex` in the head, twice, which is what a crawler acts on. `business.spec.ts`
    asserts the 200 so the day it changes the suite says so. PRD §12 question 123.
  - **Two reads have no batch endpoint** — a page of search results resolves card images one
    `GET /media/:id` at a time, and a collection resolves its entries one entity at a time. Both go
    through `"use cache"` scopes that are anonymous by construction and both are concurrent.
    PRD §12 question 124.
  - **Like and Wishlist state is optimistic and local to the session**, because `ProductStats`
    carries counts and nothing on the wire says whether _this_ viewer saved a card. PRD §12
    question 125.
  - **`masonry_home_v2` ships off**, so a fresh installation's home page is the pre-masonry one —
    `FLAG-1` working, and what `GET /feed/masonry`'s own Swagger asks for. The e2e fixture turns it
    on (and deletes the `flags:v1:` cache key, which is what makes the flip take effect inside the
    60-second TTL).
  - **`/events/new` and `/messages/:id` are honest placeholders**: each reads the real thing it was
    handed — the draft, the conversation header — and says the form is P52's and the thread view
    P30's. A 404 would have made the flows unprovable.
  - **The Lighthouse accessibility score is 89**, and the gap is P28's palette contrast defect
    (4.15:1 against the 4.5:1 AA needs). Darkening a brand colour is a design decision; it stays
    `test.fail()` and PRD §12.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26–P28 did
    not re-measure and this task did not either. Restoring the gate is P35's.
  - **114 files elsewhere in the repo are not Prettier-clean**, unchanged from P28 — only the files
    this task touched were formatted. `docs/perf/web-home-lighthouse.md` joined `.prettierignore`
    because it is regenerated on every `perf:home` run.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds.
    Unchanged since TASK-001.
