- [x] TASK-032 · 2026-09-11 · TAX-1..4, PROF-3, GEO-1, GEO-2, BIZ-1..7, HOME-6, HOME-7, REV-1, COL-1, MED-1, TS-1, TS-2, PLAN-1, PLAN-2, NOT-1, CFG-2 · 96 files (58 new in `apps/admin`, 12 edited in `apps/api`/`packages`, listed below) · all three acceptance criteria executed in two real browsers against a real API, PostgreSQL and Redis; `pnpm lint typecheck test` green (210 admin unit tests, 3 839 api, 1 012 contracts, 278 ui, 195 web, 64 config); 68 Playwright tests across Chromium and WebKit; 613 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch; three defects found and fixed, two of them in code this prompt inherited

  **Prompt:** P32 · **Commits:** `7501521` feat(contracts) the two schemas, `615e4c4` feat(api) the three reads, `3040777` feat(admin) the table and the server boundary, `f5de5d7` feat(admin) Profiles and Locations, `198e37d` feat(admin) Businesses, Home Feed and Content, `b3da103` feat(admin) Trust & Safety, Subscriptions and Notifications, `da6864b` fix(admin) the untracked `public/`, `f7e9295` fix(admin) the e2e display-name collision, `4841c26` test(admin) the three acceptance criteria, `ceb1623` chore(deps), and this entry's own docs commit. · **Requirements:** the nine feature map §40 sections the prompt names · **Design:** CLAUDE.md (Frontend) · Feature map §2, §3, §7, §8, §16, §29, §32, §35, §40 · **ADR-039**

  **The three acceptance criteria, executed**

  1. **Create a category → it appears in consumer filters.** `e2e/taxonomy.spec.ts`. End to end through the chain that matters: the console's form → a Server Action checking CSRF and `permission.taxonomy.edit` → `POST /admin/categories` → a `categories` row → the **public, unauthenticated** `/taxonomy/categories`, which is the list every consumer filter control is built from. A second test is the one worth having: it disables the category and asserts it _leaves_ the public list while staying in the admin table, because "it saved" and "a visitor can filter by it" are different facts and a console that conflated them would have somebody staging a taxonomy change conclude their write was lost. A third asserts the create is in `admin_audit` under `category`.
  2. **Approve a business submission → the business is live.** `e2e/business-submission.spec.ts`. A real submission through `POST /businesses/submissions` — so the duplicate engine runs at intake, which is what the new detail screen is about — then the §8 queue, the decision form, and the **public** `GET /businesses/:id` answering 200 with the listing's name, read with no session and no `Authorization` header. Also asserted: the new duplicate-suggestions panel answers rather than failing silently, the approved listing shows as published _and_ claimed (approving an `add` grants `business.owner` in the same transaction), the row's link opens the detail page rather than the catch-all, and the decision is in the audit log with `approved` in the diff.
  3. **Change an entitlement → `can()` changes.** `e2e/entitlements.spec.ts`. The grid → `PUT /admin/plans/:id/entitlements` → `GET /me/can` read **as a different account** — a seeded consumer subscribed to a plan of the run's own — because a Super Admin resolves `can()` differently and asserting against the operator would prove much less than the criterion claims. The revocation is asserted too: the matrix is a _replace_, so an emptied cell is a removal, which is the half of the API's design a console gets wrong. A third test forces the wrong value shape and asserts the refusal names the key.

  Plus the extended `a11y.spec.ts` (axe over sixty screens, one `<h1>` each) and `csp.spec.ts` (report-only policy clean across twenty-four screens).

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            @jeiger/config     Tests   64 passed (64)
                         @jeiger/contracts  Tests 1012 passed (1012)
                         @jeiger/ui         Tests  278 passed (278)
                         @jeiger/web        Tests  195 passed (195)
                         @jeiger/admin      Tests  210 passed (210)
                         @jeiger/api        Tests 3839 passed | 1 skipped (3840)

  $ pnpm --filter @jeiger/admin build        ✓ 68 routes (19 before)
  $ pnpm --filter @jeiger/admin test:e2e     # chromium + webkit, real API + Postgres + Redis
                         68 passed (6.1m)

  $ pnpm --filter api test:integration       # testcontainers: Postgres, Redis, Cassandra, OpenSearch
                         Test Files  29 passed (29)
                         Tests      613 passed | 6 skipped (619)   532.91s
  ```

  **What was built**

  Nine of feature map §40's sections, 46 new routes: **Profiles** (field catalogue, the topic taxonomy with its merge, the profile-facing content catalogues, the media queue and the `media.*`/`profile.*` limits); **Locations** (the four tiers of the hierarchy over one screen, GeoJSON boundary upload, service areas as a per-owner lookup); **Businesses** (listings with status and claim filters, the verification and licence queue with its expiry sweep, the §8 submission queue with duplicate suggestions, the category and attribute taxonomy with filter mappings and `can()` step-3 eligibility, venue capability, product moderation); **Home Feed** (the nine masonry rules resolved per region, paid placement, card-action counts); **Content** (reviews with the aggregate-threshold lookup, the media queue, editorial collection slots); **Subscriptions** (the plan builder, §29's matrix as a grid, quotas across plans, pricing and geo, coupons, history); **Trust & Safety** (reports and the report-reason CMS, the case desk with full case detail and the enforcement ladder, appeals, the `trust.*` rules, history); **Notifications** (the template editor with preview and versions, the three channels, the trigger catalogue, the inbox channel).

  **The three API reads this needed, added first**

  `GET /admin/business-submissions/:id/duplicates` — the row carried an id and a score; the queue needs the working, recomputed at today's thresholds with the intake finding marked, and `distinct` candidates included. `GET /admin/feed/card-actions` — `HOME-6`'s seven counters, read through `PRODUCT_FEED` because `product_stats` is `modules/business`'s table. And `?venueCapable=`/`?claimed=` on `GET /admin/businesses`, which `BusinessStore.list` had supported since P19 and the query DTO never exposed — without them §40's _Venues_ node could not ask for the rows it is about.

  **Three defects found and fixed**

  `apps/admin/public` and `apps/web/public` were **never tracked by git**. `infra/docker/web.Dockerfile` copies `public/` as its own layer and a `COPY` of a missing directory fails the image build; `scripts/serve-standalone.mjs` does the same locally, which is how this prompt's first e2e run found it. Both apps built on the machine that created theirs and nowhere else. `apps/admin` now ships a `robots.txt` a console wants anyway, `apps/web/public/.gitkeep` is tracked, and the standalone script fails with a sentence rather than an `ENOENT`.

  `components/panel.tsx` imported `readFailureMessage` from a `server-only` module and a `'use client'` component imported `TableScroll` from the same file — a build failure whose stack named `session.ts`, six modules down the chain. Six pure modules moved out from behind `server-only`, and `test/unit/server-boundary.test.ts` now walks the whole import graph from every Client Component and prints the path.

  P31's `freshAccount` built a display name from `unique.slice(0, 6)` — the first six characters of a base-36 millisecond clock, which changes every 1 296 ms — and the display name is the **only** handle an e2e seeder has on an account whose address is encrypted behind a keyed blind index. Two accounts seeded in one second shared it, and `LIMIT 1` returned the other one's id; everything downstream was then asserted against the wrong person. The seeders now use the whole suffix and refuse an ambiguous match.

  **Files touched**

  - `apps/admin` (new): `src/lib/` (`read-failure`, `profile-fields`, `entitlement-matrix`, `media-preview`, `media-status`, `notification-catalogue`, `template-variables`); `src/lib/server/` (`taxonomy`, `profiles`, `locations`, `businesses`, `feed`, `content`, `trust`, `subscriptions`, `notifications`); `src/actions/` (nine, one per section); `src/components/` (`table`, `history-panel`, `shell/section-page`, and `businesses/`, `content/`, `feed/`, `locations/`, `notifications/`, `profiles/`, `subscriptions/`, `taxonomy/`, `trust/`); `src/app/(admin)/` (46 routes across eight sections, including four detail routes); `test/unit/` (six suites); `e2e/` (three specs); `public/robots.txt`.
  - `apps/admin` (edited): `src/lib/nav.ts`, `src/lib/server/{audit,read}.ts`, `src/components/panel.tsx`, `scripts/serve-standalone.mjs`, `test/unit/{nav,server-boundary}.test.ts`, `e2e/{a11y,csp}.spec.ts`, `e2e/support/fixtures.ts`.
  - `apps/api`: `modules/business/{admin-business-queues,admin-businesses}.controller.ts`, `modules/business/dto/{business,submission}.dto.ts`, `modules/business/products/product-feed.{port,source}.ts`, `modules/business/submissions/{duplicate-detection,submission}.service.ts`, `modules/feed/admin-feed.controller.ts`, `modules/feed/dto/admin-feed.dto.ts`, and three test files.
  - `packages/contracts`: `src/feed.ts` (`CardAction*`), `src/business.ts` (`DuplicateSuggestionSchema`) and their tests. `packages/ui`, `apps/api`: three dependency bumps from `pnpm outdated`.
  - `apps/web/public/.gitkeep` (tracked, not created). `docs/adr/ADR-039-admin-operational-sections.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 questions 146–152).

  **Known and accepted**

  - **A matrix edit invalidates no subscriber's cache.** `PlanService.setEntitlements` says why — enumerating a popular plan's subscribers would be one Redis delete per account inside an admin request — so a grant is felt within `entitlement.cache_ttl_seconds`, at most sixty. The console says so on the screen; the first draft of it claimed the opposite, which is the kind of confident-sounding wrong sentence CLAUDE.md's hallucination rule is about. PRD §12 question 147.
  - **Notifications ▸ Inbox shows the channel, not another account's mailbox**, because no route reads one and this task did not add one. PRD §12 question 146.
  - **The channel screens cannot say which providers are actually configured**, because the credentials are environment values no console may read. PRD §12 question 148.
  - **Ten §40 children inside built sections name a later task** rather than rendering an empty table. PRD §12 question 152.
  - **`apps/web/public` still holds only a `.gitkeep`.** It is now tracked, so the build works; the favicon and `robots.txt` a consumer surface needs are P28's. PRD §12 question 150.
  - **The palette contrast defect is unchanged** and still `test.fail()`. P28's; PRD §12.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26–P31 did not re-measure and this task did not either. Restoring the gate is P35's.
  - **114 files elsewhere in the repo are not Prettier-clean**, unchanged since P28 — only the files each task touches are formatted.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since TASK-001.
