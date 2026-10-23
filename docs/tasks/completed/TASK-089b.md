- [x] TASK-089b · 2026-09-25 · PRD HOME-6, ANA-1 · Feature map §34 (Business dashboard, Organizer / Pro dashboard) ·
      Analytics — the business and organizer surfaces, and the web and phone beacons. _Split from TASK-089._

  **What was built.**
  - **Contracts** (`packages/contracts/src/analytics-presentation.ts`): the range presets (7/30/90 UTC days ending
    **yesterday**, the API's own default), `ANALYTICS_RATIO_FORMATS` (swept against `ANALYTICS_RATIOS` both ways),
    `formatAnalyticsFigure` (money by the currency's own exponent, `micros` for AI cost, `null` stays `null`),
    `groupAnalyticsSeries`, `analyticsCoverageGaps`, the traffic-source link helpers (`?via=`,
    `withTrafficSource`, `trafficSourceOf`) and `AnalyticsBeaconQueue` (a view once per visit, every click,
    refused shapes dropped, bounded at four batches, `restore` after a failed send).
  - **`@jeiger/ui`**: `BarChart` (single series, boxes not SVG so it renders from a Server Component; an
    unmeasured day is a dashed tick, never a zero bar; a `<details>` table view; `title` hover) and
    `BreakdownBars`; a `Charts` story (snapshot + axe).
  - **`apps/business`**: **Analytics** (`/b/:id/analytics`, `permission.business.analytics`; the nav node moved
    from TASK-093 to TASK-089b and is built) and the group console's **Statistics** (`/g/:id/statistics`, below
    §10's table, `permission.group.analytics`) — one `AnalyticsDashboard` component: range links, the coverage
    panel naming each source with missing days in words, a tile per metric (total or a dash and "Not measured
    yet", a day chart), the rates (a dash and why), the source/placement slices, the UTC hour chart. The CSV
    (`/api/analytics/export`, re-checking the subject's permission, passing the API's file through) is drawn only
    where `can('analytics.pro')` allows it; `plan`/`quota` get a sentence worded by the step, the rest nothing.
    Metric, ratio, section and source labels in `en` and `es`, swept against the catalogue.
  - **`apps/web`**: `POST /api/analytics/events` (same-origin, `AnalyticsBatchSchema`, forwards the edge headers,
    `platform: 'web'` through a new named `ApiRequest.platform` field); `lib/client/analytics-beacon.ts`
    (`sendBeacon` on `visibilitychange`/`pagehide`, one delegated click listener over
    `data-analytics-event`/`-entity` so the listing header stays a Server Component); `AnalyticsViewBeacon` in
    the listing layout, `ProductAnchorBeacon` on the products tab (the anchored product, q719); call, website and
    directions links counted in the header and the action row; `?via=` on search (`ad` for a sponsored slot,
    `map` from a pin), feed, event-venue and share links (q718).
  - **`apps/mobile`**: `src/lib/analytics.ts` (the same queue; anonymous `POST /analytics/events` with
    `x-jeiger-platform` through a new named `HttpRequest.platform` field; flushed on blur, on `AppState`
    background and at a full batch), `useAnalyticsView` on the listing and product screens, the three actions
    recorded, `via` on the search and feed pushes (typed object routes).
  - **Found and fixed**: the phone's listing screen parsed `GET /businesses/:slug` with the stored-row
    `BusinessSchema` (`categories` join rows) while the public projection sends `categoryIds` +
    `primaryCategoryId`, so **every listing failed to load on the phone** — `ListingSchema` of the projection,
    pinned by `test/listing-schema.test.ts` holding a real `api-core` response.
  - Docs: PRD §12 q718–q721, feature map §34 note, CLAUDE.md pattern (mirrored in `.claude/rules/web-consoles.md`).

  **Files.** `packages/contracts/src/{analytics-presentation.ts,index.ts}`, `test/analytics-presentation.test.ts`;
  `packages/ui/src/{components/bar-chart.tsx,index.ts,stories/core.stories.tsx}`, `test/bar-chart.test.tsx`,
  snapshot; `apps/business/src/{app/(dashboard)/b/[businessId]/analytics/page.tsx,
app/(dashboard)/g/[groupId]/statistics/page.tsx, app/api/analytics/export/route.ts,
components/analytics/{analytics-dashboard,analytics-export}.tsx, lib/{analytics-view.ts,nav.ts,
server/analytics.ts}, app/(dashboard)/b/[businessId]/[...planned]/page.tsx}`, `messages/{en,es}.json`,
  `test/unit/analytics.test.ts`, `e2e/{analytics.spec.ts,a11y.spec.ts,csp.spec.ts,support/fixtures.ts}`;
  `apps/web/src/{app/api/analytics/events/route.ts, lib/{analytics-links.ts,client/analytics-beacon.ts,
search-view.ts,server/api-client.ts}, components/{analytics/analytics-beacon.tsx,business/business-header.tsx,
business/business-actions.tsx,feed/masonry-feed.tsx,search/search-results.tsx},
app/(consumer)/{biz/[slug]/layout.tsx,biz/[slug]/products/page.tsx,events/[eventId]/page.tsx}}`,
  `test/unit/{analytics-beacon.test.tsx,search-view.test.ts}`, `e2e/{analytics-beacon.spec.ts,support/analytics.ts}`;
  `apps/mobile/{src/lib/{analytics.ts,use-analytics-view.ts,api/http.ts,api/discovery.ts},
app/{_layout.tsx,biz/[slug]/index.tsx,products/[productId].tsx,(tabs)/index.tsx,(tabs)/search.tsx}}`,
  `test/{analytics.test.ts,listing-schema.test.ts}`, `e2e/{analytics.test.ts,support/fixtures.ts}`; docs as above.

  **Verification.**
  - **Playwright, business** `e2e/analytics.spec.ts` **4/4** against a live `api-core`: the owner reads the planted
    page views (total `12`, the day chart, "Search 12" in the source slice, the UTC hour chart), the ad CTR as `—`
    with its sentence and never `0%`, the coverage panel, and — with the `analytics.pro` cell removed as a fresh
    database ships — the export sentence and no link; an Analyst with the cell set downloads
    `business-…-analytics-….csv` containing `business.page_view`; a Restaurant Host gets the permission sentence;
    an organizer reads Statistics' figures over time. The cell the spec found (`true`, left by an earlier walk)
    was put back. `a11y.spec` + `csp.spec` **15/15** (Analytics is now an audited, CSP-clean built screen; the
    planned-section tests moved to `/ads`). Desktop and 390 px screenshots checked by eye.
  - **Playwright, web** `e2e/analytics-beacon.spec.ts` **2/2**, asserting the **Cassandra row**: a listing opened
    with `?via=search` stored `business.page_view` `{platform: web, source: search}` and one
    `business.website_click`; the products tab opened with `?via=feed#<slug>` stored `product.view`
    `{platform: web, source: feed}`. **Mutation check**: with the `visibilitychange`/`pagehide` flush removed the
    first test fails. Regression: `business`, `feed`, `search` specs 26 passed, 1 pre-existing skip.
  - **Detox** `e2e/analytics.test.ts` **1/1** on `jeiger_detox` (embedded-bundle APK, `android.attached.debug`):
    a `jeiger://biz/<slug>?via=share` deep link, then Website → stored `business.page_view`
    `{platform: android, source: share}` and `business.website_click` `{platform: android}`. The first device
    run is what found the listing-schema defect above; a tap that hands off to Chrome needs
    `disableSynchronization`.
  - **Unit**: contracts 2,437 (analytics-presentation 20, fast-check), ui 302, business 303 (analytics 16),
    web 563 (beacon 4), mobile 334 (analytics 6, listing 2); api unit **8,495 passed**, 1 skipped, **11 failed — all
    in the untracked `test/quality/claude-md.test.ts`** (the unfinished `.claude/rules` move, as at P89a). No API
    code changed; the ingest route was probed live (`202 {accepted:1}`, row with `platform`).
  - **Gates**: lint (oxlint `--deny-warnings`) and typecheck clean for contracts, ui, business, web, mobile;
    prettier clean on every changed file. Full `test:integration` not run (no API change; P89a's note stands).
