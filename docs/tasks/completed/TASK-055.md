- [x] TASK-055 · 2026-09-16 · PRD GRP-1..GRP-4, EVT-1..EVT-9, CS-1..CS-7, **CS-9** (tables; charts are P89's), RST-4, RSVP-1, CFG-2 · Feature map §40 (Groups, Events, RSVPs & Attendance), §10, §11, §12, §14, §16, §22 · PDD §6, §8.1–§8.5, §21 · ADR-063 (new) · **PRD §12 q220 closed**, q321–q324 (new) · 64 files · **the acceptance criteria executed in Chromium and WebKit against the real API, PostgreSQL, Redis, Cassandra and OpenSearch**: an administrator unticks _Offered_ on a cost-sharing scheme → a **seeded consumer's own** `GET /events/:id/cost-share/schemes` (what `/events/new` renders) stops offering it → re-ticking brings it back; the approval queue shows the policy scan and an Approve writes `approved` to the row; every one of the eighteen new screens renders what only a working read produces; the six unbuilt children name TASK-086/TASK-087 · `turbo run lint typecheck test` **33/33**

  **Prompt:** P55 · **Commits:** `8ccd0b0` contracts, `0786c9c` api, `978526d` admin console, `2789d7b` e2e, `29ed31c` docs — on `p20-products`.

  **What was built**

  - **`permission.community.read` — PRD §12 q220's own predicted answer.** A new **non-mutating**, internal catalogue entry. Every **read** route on the five APIs §40's three community sections use asks it; every **decision** keeps `permission.community.manage`. The Read-only Auditor therefore holds the reads **by derivation** and gains no power to approve, close or transfer; the Community Manager holds both explicitly. One key for five modules' consoles, because they are one console's worth of subject. It also **replaced three wrong nav permissions**: P31 had gated Groups on `permission.group.edit` and Events/RSVPs on `permission.event.edit` — group-scoped organizer keys no internal role holds and no admin route ever asked for.
  - **Four new admin controllers, all `@AdminOnly()` + `permission.community.read`, all `GET`:** `/admin/events` (six §40 screens as one route and one query builder; `/rules` pairs each kind's capability with its resolved flag and states the editor limits through the _same_ `formRules(config)` helper the consumer form reads, declared **before** `:eventId` with a test asserting the order), `/admin/cost-share/proposals` (+ `:eventId` round history), `/admin/venue-bookings` (+ `:bookingId`), `/admin/rsvps`. **No writes on any of them** — PDD names no administrative transition on an event, a negotiation round, a venue booking or an RSVP, and each screen says so.
  - **Cross-module lists keep the module rule.** `EVENT_NEGOTIATION.listNegotiations` is a new narrow port method: the **owner filters and pages `events`**, and cost-share decorates the page with the scheme and the rounds from its own tables — one batch each (`termsForEvents`, `roundCountsForEvents`), never one query per row. `EventResponsesService.adminView` is `view` with the organizer check removed and _nothing else_ changed, so an administrator and the organizer read the same rounds with the same omissions (`decided_by` still never leaves; a link is still `linkOpen`, never its hash).
  - **`apps/admin` — eighteen screens.** Groups (All / Pending Approval / Private over one table with the policy-scan and duplicate evidence; a group page with the evidence, the role holders and §10's three decisions; Roles as the RBAC ladder; Discussions as the `group.discussion_*` rules plus where a report goes; Group Reviews as `entityType=group` on the existing queue). Events (a landing carrying the two §11 rules that have no §40 node; All / Meetup / Date / Community-Elite from one `EVENT_SCREENS` preset table; Online/Hybrid/Recurring with the shape as a control; Cost-Share Proposals with the **scheme catalogue editor** above the negotiations it governs; Venue Bookings). RSVPs & Attendance (RSVPs).
  - **Narrow additions to five owners:** `?visibility=` on the admin groups list, `GET /admin/groups/:groupId/roles` (reusing `RbacService.assignmentsAt`), `?entityType=` on the admin review queue, an optional `businessId` on `VenueBookingStore`'s filter so one query builder serves both consoles, `VenueService.namesOf`, `VenueBookingService.anyById`, `RsvpStore.adminList`, `EventStore.adminList`/`negotiationPage`.

  **Acceptance, and where each criterion is proven**

  - **"scheme edit changes what `/events/new` offers"** — `apps/admin/e2e/community.spec.ts`, test 1. The console's editor → a Server Action checking CSRF and `permission.config.edit` → `PATCH /admin/cost-share/schemes/:id` → the row and an `admin_audit` entry in one transaction → **a seeded consumer, reading their own event's scheme list through the route every client uses**. Asserted in both directions, so the result is about the edit rather than about its direction. Read as the organizer rather than as the operator for the reason `entitlements.spec.ts` gives: a Super Admin resolves `can()` differently, and `/events/new`'s cost-share section renders the list the API sent rather than a contracts default (P52).
  - **"Playwright smoke"** — tests 2–4 plus the extended sweeps. Each assertion names something only a working read produces, because every screen here renders a `ReadNotice` instead of failing: the seeded group in the queue with `1 policy`, `event.create.date` beside `date_events` on the Events landing, the Negotiation column, the seeded event in the list, the organizer ladder from the catalogue, `group.discussion_default_sort`. The approval decision is asserted **against the row**, not against the screen.
  - **a11y and CSP** — `a11y.spec.ts` and `csp.spec.ts` gained all eighteen screens: **no axe violations** (WCAG 2.1 A/AA, contrast tracked separately), **exactly one `h1` each**, **no CSP report**.

  **Verification (executed)**

  ```
  $ pnpm -r outdated                     only the Expo-pinned React Native group plus patch bumps to
                                         @aws-sdk/*, @anthropic-ai/sdk and fast-check — none touched here
  $ npx turbo run lint typecheck test    Tasks: 33 successful, 33 total
      api 318 files / 6074 passed, 1 skipped · contracts 58 / 1249 · admin 14 / 222 · web 283 · ui-native 309
  $ (apps/api) UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract    16 passed
      surface diff is exactly +9 routes (/admin/events, /admin/events/rules, /admin/events/{eventId},
      /admin/cost-share/proposals[/{eventId}], /admin/venue-bookings[/{bookingId}], /admin/rsvps,
      /admin/groups/{groupId}/roles) and +`query:visibility?:string[]`, +`query:entityType?:string`
  $ (apps/api) vitest run test/admin-routes.e2e.test.ts              12 passed (the four new controllers swept)
  $ infra already up; db:migrate (no pending); db:seed → 30 roles, 71 permissions
  $ (apps/admin) playwright test e2e/community.spec.ts --project=chromium   4 passed
  $ (apps/admin) playwright test e2e/community.spec.ts --project=webkit     4 passed
  $ (apps/admin) playwright test --project=chromium                  38 passed (whole suite)
  $ (apps/admin) playwright test a11y csp --project=chromium         12 passed (with the 18 new screens)
  $ prettier --check <every changed file>                            All matched files use Prettier code style!
  $ pnpm audit --audit-level high                                    4 moderate, no high/critical
  ```

  **Defects found and fixed**

  1. **A repeated query parameter with one value failed validation.** `@IsArray()` alone refuses `?status=pending`, because a repeated parameter arrives as a **string** when there is one of it and an array when there are several. P42's `GroupListQueryDto` had carried this latent since it was written — its controller tests only ever passed arrays — and P55 was the first caller to send one from a browser. Fixed with the `@Transform` `search.dto.ts` already uses, on every array query field these consoles send.
  2. **A new permission does not reach the guard until `db:seed` runs.** The RBAC catalogue is upserted by the seed, not at boot, so the first browser run refused every panel. Recorded in ADR-063 §1; it is exactly how a deploy works.
  3. **The scheme code was guessed.** The meetup equal split is `EQUAL`, not `EQUAL_SPLIT`; the spec now reads the row it is about to edit.
  4. **A seeded `policy_findings` entry of an invented shape made `/groups/all` read as unavailable.** `AdminGroupSchema` is `.strict()` over `PolicyFindingSchema`, so a fixture that invented `{kind:'flagged_keyword', term:…}` failed the whole page rather than showing a bad row — the posture P51 asked for, and the fixture was wrong. Its type is now `Record<string, unknown>[]` with a comment saying why.
  5. **Three assertions of my own were wrong, not the app's**: `getByText('offered')` matched both the badge and the checkbox label; `getByText('prohibited_term')` matched the badge and the detail cell; and a column-header assertion on an empty RSVP table cannot pass, because `DataTable` renders a sentence instead of an empty `<tbody>` — which is the behaviour worth having.
  6. `next build` regenerated `apps/admin/next-env.d.ts` (P52's and P53's defect); restored.

  **Files touched**

  - **Contracts:** `src/admin-community.ts` (new — every admin wire shape for the five consoles, each derived from an existing schema), `src/rbac.ts` (`permission.community.read`; granted to `community_manager`), `src/index.ts`; `test/admin-community.test.ts` (new), `test/rbac.test.ts` (q220's split asserted).
  - **API — new:** `modules/event/admin-events.controller.ts`, `dto/admin-event.dto.ts`; `modules/costshare/admin-proposals.controller.ts`, `dto/admin-proposal.dto.ts`; `modules/restaurant/admin-venue-bookings.controller.ts`, `dto/admin-venue-booking.dto.ts`; `modules/rsvp/admin-rsvps.controller.ts`, `dto/admin-rsvp.dto.ts`; tests `test/modules/{event/admin-events,costshare/admin-proposals,restaurant/admin-venue-bookings,rsvp/admin-rsvps}.test.ts`.
  - **API — amended:** `modules/group/{admin-groups.controller,group.store,dto/group.dto}.ts`; `modules/event/{event.store,event.module,negotiation/event-negotiation.port,negotiation/event-negotiation.provider}.ts`; `modules/costshare/{cost-share.store,costshare.module,responses/event-responses.service}.ts`; `modules/restaurant/{venue-booking.store,venue-booking.service,restaurant.module}.ts`; `modules/rsvp/{rsvp.store,rsvp.module}.ts`; `modules/business/venue/venue.service.ts`; `modules/content/reviews/{review.store,admin-reviews.controller,dto/review.dto}.ts`; tests `admin-routes.e2e.test.ts`, `contract/openapi-surface.json`, `modules/group/{group-roles,group-admin-and-services}.test.ts`, `modules/content/reviews.controllers.test.ts`, `modules/costshare/support/costshare-fakes.ts`.
  - **Admin — new:** `src/lib/server/community.ts`, `src/actions/community.actions.ts`, `src/components/community/{group-table,group-decisions,event-table,event-screen,scheme-editor}.tsx`, eighteen pages under `src/app/(admin)/{groups,events,rsvps-attendance}/`, `test/unit/community.test.ts`, `e2e/community.spec.ts`.
  - **Admin — amended:** `src/lib/nav.ts` (built tasks, the three permissions, six child task overrides), `src/lib/server/content.ts` (`entityType`), `test/unit/{nav,server-boundary}.test.ts`, `e2e/{a11y,csp}.spec.ts` (+18 screens), `e2e/support/fixtures.ts` (groups, a Meetup draft, the offered schemes, the scheme row).
  - **Docs:** `docs/adr/ADR-063-community-consoles.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 q220 closed, q321–q324 added), `docs/jeiger-feature-map.md` §10, §11, §12, §14, `CLAUDE.md` (a console over rows five modules own), `Pending_Tasks.md`, `Completed_Tasks.md`.
  - **Dependencies:** none added.

  **Known and accepted**

  - **`CS-9` is half-shipped by design.** The rows an acceptance or counter-proposal rate is computed from are here; the charts are TASK-089's, which owns the read model. A rollup computed here would be a second, staler one.
  - **No administrative cancel of an event** (q321), **the Events landing resolves flags globally** (q322), **no platform-wide list of group discussions** (q323), and **two screens live on pages §40 gives them no node for** (q324) — each recorded rather than invented around.
  - The Analytics role does **not** pick up `permission.community.read`: only `readonly_auditor` is derived, and every other internal role carries an explicit list. Adding it there is a deliberate grant somebody should make, not a side effect.
  - `test:integration` (Testcontainers) was not run: the two new store queries are covered by the browser suite against the real PostgreSQL, and no migration or entity changed.
  - The e2e needs `DATABASE_URL` exported into the Playwright process; without it the suite skips with `STACK_REQUIRED` rather than failing.
