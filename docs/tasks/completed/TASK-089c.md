- [x] TASK-089c · 2026-09-25 · PRD ANA-1, CS-9, MON-5, HOME-6 · Feature map §34, §40 (Analytics) · Analytics — the
      §40 consoles. _Split from TASK-089._

  **What was built.**
  - **`apps/admin` Analytics** (`/analytics` + eight children, `permission.analytics.view`; nav section built as
    `TASK-089`): one table (`lib/analytics-consoles.ts`) drives Platform, Consumer, Business, Organizer, Dating,
    Events & RPS (`CS-9`), Revenue (`MON-5`) and Geographic over `GET /admin/analytics/dashboards/:dashboard`,
    parsed with the contracts schema. Each draws the range links, the coverage panel in words, a tile per metric
    (money one tile per currency, never summed), the rates (a dash and why), the slices, the UTC hour charts
    (the shared `@jeiger/ui` marks and contracts presentation rules from P89b), a CSV download
    (`/api/analytics/export`, closed dashboard list, session added, file passed through) and the "who led" lists
    over `GET /admin/analytics/top`, named from the owners' public reads with unpublished subjects shown by id
    (q723). Business and Organizer narrow by `?subjectId=` (a GET form; a non-uuid is ignored) and a leader row
    narrows to itself.
  - **HOME-6** masonry dashboard drawn below Home Feed ▸ Card Actions' counters (q724).
  - **Dashboard** "Usage and revenue": monthly active accounts, new accounts, events created, RPS games decided,
    net revenue per currency, last 30 UTC days; `await connection()` before reading the clock.
  - **Users cohorts** (Consumers, Business Owners/Staff, Organizers, Plus/Premium, Suspended/Banned) re-pointed
    from TASK-089c to PRD §12 q722: they are lists of people, which the analytics module does not keep.
  - Docs: PRD §12 q722–q724, feature map §34 note, CLAUDE.md pattern (mirrored in `.claude/rules/web-consoles.md`).

  **Files.** `apps/admin/src/{lib/analytics-consoles.ts, lib/server/analytics.ts, lib/nav.ts, lib/server/users.ts,
components/analytics/{analytics-console,analytics-console-page}.tsx, app/api/analytics/export/route.ts,
app/(admin)/analytics/{page.tsx,platform,consumer,business,organizer,dating,events-rps,revenue,geographic},
app/(admin)/page.tsx, app/(admin)/home-feed/card-actions-likes-wishlists-ratings-gifts/page.tsx,
app/(admin)/users/[entry]/page.tsx}`, `test/unit/{analytics-consoles.test.ts,nav.test.ts}`,
  `e2e/{analytics.spec.ts,support/fixtures.ts}`; docs as above.

  **Verification.**
  - **Playwright** `e2e/analytics.spec.ts` **4/4** against a live `api-core`: link check — the landing and all
    eight consoles plus Card Actions' "Over time" render for the Analytics role with the range links, figures and
    no error boundary; a business planted under a fresh uuid (900,000 + 99,999 page views) leads "Most-viewed
    businesses" as its id with "(not published)", the row narrows the console (`Narrowed to …`, total `999,999`,
    the CTR a dash), and the CSV `analytics-admin-business-<id>-….csv` contains `business.page_view`; the
    Dashboard's usage tiles render; a Trust & Safety operator gets "You do not hold the permission this section
    reads with." and no figures. `a11y.spec` + `csp.spec` + `readonly.spec` **17/17** (the axe, one-h1 and CSP
    sweeps cover every built node, now including Analytics; the palette-contrast case is the declared expected
    failure). Revenue console screenshot checked by eye (section headings were raw keys — fixed with a label
    table swept against the catalogue).
  - **Unit**: admin **374** (analytics-consoles 7: consoles = §40 children in order, every admin dashboard drawn
    once, only the two subject dashboards narrow, every top list a summed metric of its subject on its own
    dashboard, every section and source labelled; nav 1 updated).
  - **Gates**: admin lint (`--deny-warnings`), typecheck and `next build` clean; prettier clean. No API or
    contracts code changed in this task; P89b's full-suite numbers stand (api unit 8,495 passed; the only
    failures the untracked `claude-md.test.ts`).
  - **Full `test:integration`** (run after both P89b and P89c were committed, with the local stores, the dev
    watcher, MongoDB and OneDrive stopped to free memory — the first attempt was stopped by Claude Code for low
    memory after 12 files): **67/67 files, 1,149 passed, 6 skipped, 0 failed**, 778 s.
