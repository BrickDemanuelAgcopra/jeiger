- [x] TASK-044 · 2026-09-13 · PRD EVT-4, RST-4, INB-1, BIZ-5, BIZ-6 · Feature map §9, §11, §22, §24, §32, §38 · PDD §4, §5.2, §6, §8.5, §11, §12, §21 (`venue.request_on_send`) · ADR-052 · PRD §12 q228–233 (new) · **`modules/restaurant` opens with venue event bookings.** An event's venue is asked at PDD §8.5's trigger, the request lands in the venue's business inbox as a Venue request thread, the venue accepts / declines / proposes a time, and acceptance blocks capacity.

  **Prompt:** P44 · **Commits:** `e404fdc` contracts, `cfc61a1` ports + index-backed venue search, `940e0ab` event venue gate, `d73bc0a` event-bus boot fix, `6145510` restaurant module, `f3bee71` web, `81e257e` integration test, `22b9b8c` docs.

  **What was built**
  - `venue_bookings` (the prompt's columns; `proposed_slot` as a start/end pair; `conversation_id`, `decided_by`, `decided_at`) and `venue_theme_notices`. CHECKs: status catalogue, slot forwards, party ≥ 1, proposal pair, `capacity_blocked = (status = 'accepted')`; partial unique index = one active booking per event.
  - `VenueBookingTriggerListener`: `event.sent` requests only when `venue.request_on_send` is on; `event.confirmed` always (idempotent); `event.updated` withdraws a booking whose venue/slot moved and re-requests if due; `event.cancelled` withdraws and releases capacity.
  - Routing through social's new **`BUSINESS_THREADS`** port (thread keyed on `subject_type`/`subject_id`, `system` lines via `MessageService.appendSystem`, team = `permission.inbox.manage`); `business.venue_request`, `business.theme_product_used`, `events.venue_booking_decision` templates with copy; `ConversationResponse.subjectType/subjectId`.
  - `POST /businesses/:businessId/venue-bookings/:bookingId/{accept,decline,propose-time}` with `@RequiresPermission('permission.reservation.manage')` + `@Requires('venue.book')` + category context; `GET` list/one; organizer `GET /events/:eventId/venue-booking`. Capacity: overlap sum under `pg_advisory_xact_lock` on the venue. Pre-order of the venue's themed products recorded. `venue.booking.updated` emitted.
  - Organizer `venue.book`: asked when a venue is bound on create/edit (`EventCapabilities.assertVenueBooking`, venue categories). Event facts via **`EVENT_BOOKINGS`** (event module now `@Global()` for it).
  - Venue search on `business_index` via **`VENUE_INDEX`** (search), hydrated from PostgreSQL with category eligibility and a PostgreSQL fallback; `startsAt`/`durationMin`/`partySize` give each result an availability hint (`evaluateVenueAvailability`, occupancy from `VENUE_OCCUPANCY`).
  - "Create Event here": public business response `venueBookable`; `create_event` precondition kind `venue`; web passes it.
  - **Found and fixed:** api-core boot hung (>120 s) once a fourth-stream consumer existed — all event-bus consumers share one `streams` connection and each started loop parks it on `XREADGROUP BLOCK`, so later `XGROUP CREATE`s queued behind them. `EventBusRegistry` now creates every group before any loop starts; regression test fails without the fix. Steady-state latency recorded as q233.

  **Acceptance, and where each criterion is proven**
  - **Booking created at correct trigger per config** — `test/modules/restaurant/venue-booking-trigger.test.ts` (25 tests): {`event.sent`,`event.confirmed`} × {`request_on_send` false,true} matrix; send-then-confirm asks once; redelivery = one row, one thread, one notification; no venue/slot/organizer/cancelled → nothing; listener routes all four events and never rethrows.
  - **Capacity block prevents overlapping accept** — `venue-booking-capacity.test.ts` (18): overlapping accept refused `capacity {capacity 40, held 30, partySize 20}`; back-to-back allowed; exact fit; per-venue; released after withdrawal; every forbidden transition. `test/integration/venue-booking.integration.test.ts` (11, real PostGIS 16-3.5): two concurrent acceptances with the first paused between count and write → exactly one accepted. **Mutation check:** with `lockVenue` made a no-op the race test fails (1 failed | 10 passed); restored → 11 passed. Unit mutation (capacity check disabled) → 2 failures.
  - **Inbox thread visible to business Manager, not Billing Only** — `venue-inbox-visibility.test.ts` (12): RBAC answered by `grantsAllow` over the shipped `rbac.ts` catalogue; the thread's business side contains Manager and Customer Service, not Billing Only nor another business's Manager; real `RolesGuard` on `BusinessInboxController.thread/list` and on every `VenueBookingsController` handler admits Manager, refuses Billing Only; the three decisions carry `venue.book`.

  **Verification (executed)**

  ```
  $ pnpm lint                         Tasks: 10 successful, 10 total
  $ pnpm typecheck                    Tasks: 13 successful, 13 total
  $ pnpm test                         Tasks: 13 successful, 13 total
      contracts 48 files / 1099 passed · api 282 files / 5437 passed, 1 skipped
      config 67 · ui 278 · web 204 · admin 210 · business 148
  $ vitest (temporary PostGIS-only config) test/integration/{venue-booking,event,business,migrations}.integration.test.ts
      Test Files 4 passed · Tests 82 passed (venue-booking 11)
  $ UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract   16 passed, surface regenerated (+venue-bookings routes, subjectType/subjectId, venueBookable, availability)
  $ prettier --check <every changed file>   All matched files use Prettier code style!
  $ pnpm -r outdated   only the React Native / Expo group (unchanged; no compatible upgrade)
  ```

  **Integration caveat.** As in TASK-043, the shared harness's OpenSearch Testcontainer never became healthy while `jeiger-k3s` runs ("URL / not accessible after 120000ms"), so the four PostgreSQL files ran through a temporary Vitest config starting only the pinned PostGIS image; that config and its setup file were deleted. The full `test:integration` project and `test:cov` were **not** run locally. The integration file's final lint fix (an equivalent `toMatchObject` assertion) was made after the recorded run.

  **Files touched**
  - **New — contracts:** `src/venue-booking.ts`, `test/venue-booking.test.ts`.
  - **Amended — contracts:** `index.ts`, `business.ts` (venue query/result), `business-actions.ts` (`venue` kind), `domain-events.ts` (`venue.booking.updated`), `notification-templates.ts` (3 keys); tests for business actions and templates.
  - **New — api:** migration `1789002600000-CreateVenueBookings.ts`; `modules/restaurant/{restaurant.module,venue-booking.service,venue-booking.store,venue-booking.events,venue-booking-errors,venue-booking-trigger.listener,theme-notice.service,venue-bookings.controller,event-venue-booking.controller,venue-occupancy.provider,restaurant-data-rights.contributor}.ts`, `entities/venue-booking.entity.ts`, `dto/venue-booking.dto.ts`; `modules/event/bookings/event-bookings.{port,provider}.ts`; `modules/social/inbox/business-threads.{port,service}.ts`; `modules/search/query/venue-index.{port,service}.ts`; `modules/business/venue/venue-occupancy.port.ts`; `modules/notification/seed/venue-copy.ts`.
  - **Amended — api:** `app.module.ts`, `api-worker.module.ts`, `infra/database/entity-registry.ts`, `infra/event-bus/{event-bus.registry,event-bus.consumer}.ts`, `modules/event/{event.module,gating/event-capabilities.service,lifecycle/event.service}.ts`, `modules/social/{social.module,messaging/message.service,messaging/conversation.store,messaging/conversations.controller,dto/messaging.dto}.ts`, `modules/search/search.module.ts`, `modules/business/{venue/venue.service,business.store,businesses.controller,dto/business.dto,hours/hours.service}.ts`, `modules/notification/seed/notification-template-defaults.ts`, `vitest.config.ts` (restaurant leaves the coverage exclude list).
  - **Tests — api:** new `test/modules/restaurant/{venue-booking-trigger,venue-booking-capacity,venue-inbox-visibility,venue-booking-seams}.test.ts`, `support/restaurant-fakes.ts`, `test/integration/venue-booking.integration.test.ts`; amended `test/modules/business/{venue.service,business.controllers,businesses.controller}.test.ts` + fakes, `test/modules/event/{event-lifecycle,event-type-gate}.test.ts`, `test/modules/social/conversations.test.ts` + fakes, `test/modules/notification/seed-and-dto.test.ts`, `test/infra/event-bus.registry.test.ts`, `test/coverage-exclusions.test.ts`, `test/contract/openapi-surface.json`.
  - **Web:** `src/lib/server/business.ts`, `test/unit/business-view.test.ts`.
  - **Docs:** `docs/adr/ADR-052-venue-bookings.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q228–233, READMEs of `restaurant`, `social`, `event`, `business`, `search`; `CLAUDE.md` (inbox-routing / event-facts port / cross-row lock pattern); `Pending_Tasks.md`.
  - **Dependencies:** none added.

  **Known and accepted**
  - Nothing publishes `event.sent` / `event.confirmed` until P45–P47; the consumer is tested against envelopes.
  - Pre-order quantity is 1 each (q228). Moving an event withdraws even an accepted booking; the organizer answers a proposed time by editing the event (q229). Theme notices have no actions (q230). A Restaurant Host decides without being on the thread (q231). Availability is a hint; party growth after acceptance is not re-counted (q232). Event-bus consumers still share one connection (q233).
  - P54 builds the dashboard UI for the thread actions and bookings calendar.
