- [x] TASK-033 · 2026-09-12 · BIZ-1, BIZ-2, BIZ-3, BIZ-4, CFG-2, INB-1, PLAN-1, PLAN-3, PAY-1, AUTH-4 · 183 files (140 new in `apps/business`, 12 new + 19 edited in `apps/api`, plus `packages/contracts`, `packages/config`, `apps/web`, `infra/docker` and the docs, listed below) · both acceptance criteria executed in two real browsers against a real API, PostgreSQL and Redis; `pnpm lint typecheck test` green (148 business unit tests, 3 890 api with 1 skipped, 1 018 contracts, 278 ui, 210 admin, 195 web, 67 config); 42 Playwright tests across Chromium and WebKit; 613 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch; the `web-business` image built from the manifest; four defects found and fixed, one of them in code this prompt inherited

  **Prompt:** P33 · **Commits:** `3d17376` feat(api) the six reads and writes the dashboard needs, `bdaa6cd` feat(business) the scaffold and every Phase-1 section, plus this entry's fix, chore, test and docs commits. · **Requirements:** BIZ-1..4, CFG-2, INB-1, PLAN-1/3, PAY-1, AUTH-4 · **Design:** CLAUDE.md (Frontend) · Feature map §7, §8, §9, §16, §17, §24, §28, §29, §38 · **ADR-040**

  **The two acceptance criteria, executed**

  1. **Claim → add product → mark venue-capable → the product appears in consumer masonry and venue search.** `e2e/claim-to-masonry.spec.ts`, one run end to end: a real `POST /businesses/submissions` claim, approved by a seeded Business Verification operator through `/admin/business-submissions/:id/decision` (which grants `business.owner` in the same transaction), then sign-in to the dashboard, a product created through the editor with an uploaded image and published, then the venue form marked available with a capacity — and finally the two reads that matter, both **unauthenticated**: `GET /feed/masonry` returns the product and `GET /businesses/venues` returns the listing. "It saved" and "a visitor can see it" are different facts, which is why neither assertion uses the owner's session. The spec also asserts the activity log has the listing's own rows in it.
  2. **A Billing Only role cannot edit the listing.** `e2e/billing-only.spec.ts`, four assertions at three layers: the listing nav node is not drawn, `/b/:id/listing` renders the refusal naming the missing permission rather than an editor, the Server Action forced anyway is refused, and `PATCH /businesses/:id` with that account's own token answers **403** while `GET /me/billing` answers 200 — so the refusal is about the permission and not about the session. Nothing in the app names the role: `test/unit/nav.test.ts` derives the same conclusion from the `packages/contracts` matrix for all eight business roles.

  Plus `a11y.spec.ts` (axe over every screen, one `<h1>` each, skip link, landmarks) and `csp.spec.ts` (the report-only policy clean across fifteen dashboard screens and four account screens, the hardening headers, the signed-out redirect carrying `?next=`).

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            @jeiger/config     Tests   67 passed (67)
                         @jeiger/contracts  Tests 1018 passed (1018)
                         @jeiger/business   Tests  148 passed (148)
                         @jeiger/web        Tests  195 passed (195)
                         @jeiger/admin      Tests  210 passed (210)
                         @jeiger/ui         Tests  278 passed (278)
                         @jeiger/api        Tests 3890 passed | 1 skipped (3891)

  $ pnpm --filter @jeiger/business build     ✓ 22 routes
  $ pnpm --filter @jeiger/business test:e2e  # chromium + webkit, real API + Postgres + Redis
                         42 passed (4.2m)

  $ pnpm --filter api test:integration        # testcontainers: Postgres, Redis, Cassandra, OpenSearch
                         Test Files  29 passed (29)
                         Tests      613 passed | 6 skipped (619)   459.73s

  $ pnpm --filter api build && pnpm --filter api db:migrate
                         AddClosureReopenRequests1789002200000 applied

  $ docker build -f infra/docker/web.Dockerfile --target runtime \
      --build-arg APP=business --build-arg PORT=3002 .          → succeeded
  ```

  **What was built**

  `apps/business` — 140 files, 22 built routes — the whole Phase-1 dashboard: sign-in with the `AUTH-4` MFA challenge; `BIZ-2` onboarding (`/start`, `/start/add`, `/start/claim`, my submissions); a business picker that redirects when there is exactly one; and per listing, at `/b/:businessId/…`, the **listing editor** (every `BIZ-1` field, map pin, service area, categories, attributes, highlights, meet-the-owner, name-change and closure/reopen requests), the **hours manager** (weekly grid, dated overrides, holiday template, closures), **media** (upload, caption, reorder, delete), **Products** (CRUD, images, stock, tags, featured behind an entitlement prompt), **Venue settings** (available-as-venue, capacity, pricing, availability calendar), **team management** (`CFG-2`: role, job title, per-location and per-module access, remove), the unified **Inbox** (`INB-1`: threads, status, spam, archive, search, attachments, reply), **reviews** with public and private replies, **plan & billing** (`PLAN-1/3`, `PAY-1`: Stripe Elements, subscribe/upgrade/cancel with reason, invoices, Connect payout onboarding), the **business activity log**, **verification and licence submission**, and settings with the dashboard language and data export. Localised in English and Spanish through next-intl's cookie-based setup. `web-business` was the last `buildable: false` row in `infra/docker/images.json`; every deployable PDD §16 names now builds.

  **The six API additions this needed, added first**

  `GET /me/businesses` — the location switcher had no data source: `GET /me/roles` flattens scope by design, so a Manager at three locations and a Billing Only member at a fourth were indistinguishable. It resolves permissions **per listing** from the role catalogue, which is what makes criterion 2 true by derivation. `GET /businesses/:id/activity` — `AuditQuery` gains `entityRefs`, and an empty ref list answers nothing rather than dropping the filter. **Owner-side audit records** — the log was empty without them, because only admin paths called `AuditService.record`; listing, categories, attributes, highlights, venue and the four product verbs now record inside the transaction that makes the change, and `updateAsAdmin`'s separate record is gone. `GET|PUT|DELETE /businesses/:id/service-area` in `modules/geo`, the module that owns the table. `POST /businesses/:id/closures/:id/reopen-request` plus `reopen_requested_at` and its CHECK constraint. `GET /me/billing/invoices` with the archived-PDF signed URL. And `GET /plans`, public, publishing a price list and withholding what an administrator decides in private.

  **Four defects found and fixed**

  `apps/web`'s add-a-business form had **never produced a valid submission**: it sent `address.city` where `BusinessAddressSchema` names the field `locality`, and `BusinessSubmissionPayloadSchema` is `.strict()` — so every `add` had been refused with `Unrecognized key: "city"` since P29. Found because the dashboard went through the same union; fixed in `apps/web`, pinned by a test in `apps/business`.

  `Number('') === 0`, so a latitude typed with the longitude left blank became `(51.5, 0)` — finite, plausible, and exactly the Null Island value `validateBusinessCoordinates` exists to refuse. `numberOrNull` in `lib/listing-form.ts`; found by a unit test written before the code was run.

  **`z.record` with an enum key is exhaustive in zod 4**, so `VenueFormSchema.venueAvailability.weekly` demanded all seven weekdays and refused a venue open on Friday evenings alone. `z.partialRecord`, which is what `WeeklyHoursSchema` in `packages/contracts` uses for the same reason. Found by the browser spec.

  Nest answers a handler returning `null` with an **empty body**, which `readJson` turns into `undefined` — so `area === null` was false while `area.locationId` threw, on the listing screen of any business with no service area. Normalised once in `lib/server/business.ts`. Found by the accessibility sweep.

  **Files touched**

  - `apps/business` (new, 140): `package.json`, `next.config.ts`, `postcss.config.mjs`, `tsconfig.json`, `vitest.config.ts`, `playwright.config.ts`, `scripts/serve-standalone.mjs`, `public/robots.txt`, `.env.example`; `src/proxy.ts`; `src/lib/` (`cookies`, `nav`, `membership`, `routes`, `listing-form`, `hours-form`, `product-form`, `venue-form`, `team-form`, `review-form`, `verification-form`, `billing-form`, `read-failure`, `security/`); `src/lib/server/` (twenty modules: `env`, `api-client`, `session`, `csrf`, `bff`, `read`, `can`, `memberships`, `business`, `products`, `inbox`, `reviews`, `media`, `billing`, `team`, `activity`, `taxonomy`, `security`, `api-failure`); `src/actions/` (fifteen, including `guard.ts`); `src/app/` (28 routes across `(auth)`, `(onboarding)`, `(dashboard)` and `api/`); `src/components/` (`shell/`, `listing/`, `hours/`, `media/`, `products/`, `venue/`, `team/`, `inbox/`, `reviews/`, `verification/`, `billing/`, `onboarding/`, `can/`, plus `panel`, `table`, `section`, `form-message`, `csrf-field`); `src/i18n/` + `messages/{en,es}.json`; `test/unit/` (six suites, 148 tests); `e2e/` (four specs + three support modules).
  - `apps/api` (new): `modules/business/me-businesses.controller.ts`, `modules/business/activity/{business-activity.controller,business-activity.service}.ts`, `modules/business/dto/activity.dto.ts`, `modules/geo/service-areas/business-service-areas.controller.ts`, `modules/entitlement/plans/plans.controller.ts`, `migrations/1789002200000-AddClosureReopenRequests.ts`, and five test suites.
  - `apps/api` (edited): `modules/config/audit.service.ts` (`AuditEntityRef`, `entityRefs`), `modules/business/{business.constants,business.store}.ts`, `modules/business/listing/business.service.ts`, `modules/business/hours/hours.service.ts` (`requestReopen`), `modules/business/venue/venue.service.ts`, `modules/business/products/{product.service,product.constants}.ts`, `modules/business/business.module.ts`, `modules/geo/geo.module.ts` + `dto/geo.dto.ts`, `modules/entitlement/{entitlement.module,plans/dto/plans.dto}.ts`, `modules/commerce/billing/me-billing.controller.ts`, `test/infra/dockerfiles.test.ts`, `test/support/fakes.ts` and five existing suites.
  - `packages/contracts`: `src/business.ts` (`MyBusinessSchema`, `MyBusinessesSchema`) and its test. `packages/config`: `src/env.schema.ts` (`businessEnvSchema`) and its test.
  - `apps/web`: `src/actions/business.actions.ts` (the `city`/`locality` fix). `infra/docker/images.json` (`web-business` buildable).
  - `docs/adr/ADR-040-business-dashboard.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` (§12 questions 153–163).

  **Known and accepted**

  - **The map pin is two number fields.** A draggable map needs a tile provider and `NEXT_PUBLIC_MAPS_PUBLIC_KEY`, which a deployment may not have; `validateBusinessCoordinates` refuses `(0, 0)` and a point outside the named location, so the platform catches the failure a map would prevent. PRD §12 question 163.
  - **A team member is added by account id**, because there is no invite-by-email flow and inventing one would create an account for somebody else at an address only the inviter has verified. The roster shows ids for the same reason. PRD §12 question 158.
  - **The holiday-template picker is read-only**, because no route lists the templates on offer and a text box for a uuid is a control nobody can use. PRD §12 question 162.
  - **A `notFound()` reached after streaming answers 200**, so the dashboard's 404s are asserted by content. The page a visitor sees is correct, and it is the same page for an unknown path and for a listing they do not work at. PRD §12 question 160.
  - **The 404 page reports a `style-src-elem` violation in WebKit** — Next injects an inline `<style>` into its error boundary without the nonce. Report-only, nothing blocked, no built screen reports anything. PRD §12 question 161.
  - **The venue screen has no client-side `<Gate>`**, because `GET /me/can` cannot answer `venue.book`: step 3 needs `categoryIds`, which only the write request carries. The three refusals arrive from the action instead. PRD §12 question 159.
  - **`GET /plans` publishes no entitlement matrix**, and the dashboard language is a per-browser cookie rather than an account field. PRD §12 questions 156 and 157.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26–P32 did not re-measure and this task did not either. Restoring the gate is P35's.
  - **The palette contrast defect is unchanged** and still `test.fail()`. P28's; PRD §12.
  - Files elsewhere in the repo remain not Prettier-clean, unchanged since P28 — only the files each task touches are formatted. Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since TASK-001.
