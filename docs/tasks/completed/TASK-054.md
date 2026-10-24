- [x] TASK-054 · 2026-09-15 · PRD RST-4, INB-1 · Feature map §22, §24 · PDD §6, §8.5, §21 (`venue.request_on_send`) · ADR-062 · PRD §12 q317–q320 (new) · **`apps/business` gains the venue request console.** A confirmed Date Event's venue request now has somewhere to be answered: a Bookings section with a queue, a week calendar and the three PDD §8.5 decisions, the same card and actions on its Inbox thread, theme notices told apart from messages, and a read-only panel explaining how any of it reaches the inbox.

  **Prompt:** P54 · **Commits:** `8ce0bbf` contracts, `66c81ad` api (routing, titles, subject filter), `0172a58` ActionForm lift, `32e382b` business console, `1bcdacd` tests, `e0c5fdb` docs.

  **What was built**

  - **Two entry points to one booking, each named after the permission its own API routes ask for** (PRD §12 q231). New nav node **Bookings** (`permission.reservation.manage`): `/b/:id/bookings` (queue + week calendar + routing panel) and `/b/:id/bookings/:bookingId`. The **Inbox thread** (`permission.inbox.manage`) grows the same `BookingCard` + `BookingActions` above its messages. A viewer holding only the inbox permission gets the card and a sentence naming `permission.reservation.manage` — never a button that 403s.
  - **`BookingActions`** draws only the transitions `canTransitionVenueBooking` allows; Accept / Decline / Propose time as three separate Server Actions (a hidden `decision` field is whatever the browser sends). `capacity`, `illegal_transition` and `not_bookable` each get their own sentence, the first carrying the API's `capacity`/`held`/`partySize`. Propose time is a date + clock time + minutes read as the **venue's** wall clock.
  - **`lib/booking-calendar.ts`** — pure, clock-free week arithmetic in the venue's IANA zone on contracts' `localDateOf`/`instantOfZoned`; `?week=` addressed, prev/next as anchors, an overnight slot drawn in two columns, a malformed `?week=` falling back to this week.
  - **Occupancy as pure contracts arithmetic** (`slotsOverlap`, `placesHeldFor`, `occupancyOf`) over the page the screen already read — the list filter is overlap-shaped, so no capacity route and no N+1 (q318). A view, never a promise: the refusal stays the API's under its lock. No capacity stated ⇒ no number, not a zero.
  - **Routing panel**, read-only: `GET /businesses/:id/venue-bookings/routing` resolves the trigger from `venue.request_on_send` through the config ladder and both holder counts from `RbacService` (the same resolution `BusinessInboxService.teamOf` uses), so nothing can drift from what happens. Feature map §24 keeps the _rules_ in the Super Admin column (q317). Declared **before** `GET :bookingId`, asserted by a test.
  - **Two narrow API additions on the modules that own the data:** `EVENT_BOOKINGS.titlesFor(ids)` (one batch per page; a port failure loses labels and keeps rows) and `GET /businesses/:id/inbox?subjectType=` taking `venue_booking | theme_notice | none`, where `none` becomes `IS NULL`. Contracts gain `eventTitle`, `VenueRoutingSchema`, `INBOX_SUBJECT_FILTERS`/`NO_THREAD_SUBJECT`.
  - **Inbox** gains a subject filter in its GET form and a per-row subject badge; a `theme_notice` thread renders a line saying there is nothing to answer (q230).
  - P51's `ActionForm`/`Submit` moved from `components/groups/` to `components/action-form.tsx` — same primitive, three import lines, no behaviour change.

  **Acceptance, and where each criterion is proven**

  - **Playwright: confirmed Date Event → venue request appears → accept → organizer notified** — `apps/business/e2e/venue-bookings.spec.ts`. The organizer's half runs through the real API routes as the organizer (`POST /events`, `PATCH` to bind the venue, add participant, `PUT /cost-share` FIFTY_FIFTY, publish, `participants/send`, then the invitee answering `POST /i/:eventId/respond` with a planted link) so the negotiation actually reaches **Confirmed** and actually fires `event.confirmed`; the venue's half runs through this task's screens. Asserted: the request appears in the Bookings queue (`data-status="requested"`, party 2, `0 of 40` held, "fits"), on the calendar, and as a **Venue request** thread in the inbox under `?subjectType=venue_booking`; **Accept** from the thread moves the row to `accepted`; the organizer's own `GET /events/:id/venue-booking` answers `{status: 'accepted', capacityBlocked: true}` and the decision is a system line in the thread they share. Two further tests browse the permission split: a **Restaurant Host** reaches `/bookings` and is refused `/inbox` by name, and a **Customer Service** account sees the card with `booking-permission-required` and no Accept button.

  **Verification (executed)**

  ```
  $ pnpm lint                Tasks: 10 successful, 10 total
  $ pnpm typecheck           Tasks: 13 successful, 13 total
  $ pnpm test                Tasks: 13 successful, 13 total
      api 314 files / 6045 passed, 1 skipped · contracts 56 / 1212 · business 8 / 189
  $ UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract   16 passed
      surface diff is exactly +`/businesses/{businessId}/venue-bookings/routing` and
      +`query:subjectType?:string` on the inbox list
  $ prettier --check <every changed file>   All matched files use Prettier code style!
  $ pnpm -r outdated   only the React Native / Expo group plus patch bumps to
      @aws-sdk/*, @anthropic-ai/sdk and fast-check in @jeiger/api — none touched here
  ```

  **Not run locally, and why.** `pnpm --filter @jeiger/business test:e2e` needs the full local stack (`infra:up`, `db:migrate`, `db:seed`, a running `api-core`, and both the business and consumer builds serving). It was **not executed in this session**, so the acceptance criterion is written and lints and typechecks but is **not yet evidenced by a run** — the same caveat TASK-044 and TASK-053 recorded for their integration and browser suites. The spec skips with the exact commands rather than failing when the stack is absent.

  **Files touched**

  - **Contracts:** `src/venue-booking.ts` (`eventTitle`, `NO_THREAD_SUBJECT`, `INBOX_SUBJECT_FILTERS`, `slotsOverlap`, `placesHeldFor`, `occupancyOf`, `VenueRoutingSchema`); `test/venue-booking.test.ts` (+34 tests).
  - **API — amended:** `modules/event/bookings/event-bookings.{port,provider}.ts`; `modules/restaurant/{venue-booking.service,venue-bookings.controller,dto/venue-booking.dto}.ts`; `modules/social/{dto/messaging.dto,inbox/business-inbox.controller,inbox/business-inbox.service,messaging/conversation.store}.ts`; READMEs of `restaurant` and `social`.
  - **API — tests:** new `test/modules/restaurant/venue-booking-routing.test.ts`, `test/modules/social/inbox-subject-filter.test.ts`; amended `venue-inbox-visibility.test.ts`, `venue-booking-capacity.test.ts`, `support/restaurant-fakes.ts`, `test/integration/venue-booking.integration.test.ts`, `test/contract/openapi-surface.json`.
  - **Business — new:** `src/lib/{booking-calendar,booking-copy}.ts`, `src/lib/server/venue-bookings.ts`, `src/actions/venue-booking.actions.ts`, `src/components/bookings/{booking-card,booking-actions,bookings-calendar,routing-panel}.tsx`, `src/app/(dashboard)/b/[businessId]/bookings/{page.tsx,[bookingId]/page.tsx}`, `test/unit/booking-calendar.test.ts`, `e2e/venue-bookings.spec.ts`.
  - **Business — amended:** `src/lib/nav.ts`, `src/lib/server/inbox.ts`, `src/app/(dashboard)/b/[businessId]/inbox/{page.tsx,[conversationId]/page.tsx}`, `messages/{en,es}.json`, `test/unit/{nav,server-boundary}.test.ts`, `e2e/{a11y,csp}.spec.ts`, `e2e/support/fixtures.ts`; `src/components/groups/action-form.tsx` → `src/components/action-form.tsx` with three import updates.
  - **Docs:** `docs/adr/ADR-062-venue-request-console.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q317–q320, `docs/jeiger-feature-map.md` §22 and §24, `CLAUDE.md` (two-consoles / read-model-arithmetic pattern), `Pending_Tasks.md`.
  - **Dependencies:** none added.

  **Known and accepted**

  - The Bookings queue is **this week's** outstanding requests, because it is a filter of the calendar's page — which is what lets `occupancyOf` count over one page (q318). The screen says so.
  - A venue whose plan lapses reads its bookings and cannot answer them; the three buttons are drawn and refuse with the pipeline's own reason (q320).
  - The organizer still answers a proposed time by editing the event; no accept-proposal action was invented (q229, restated as q319).
  - "Organizer notified" is asserted as the two things the organizer can see. The email and push are `notification-worker`'s and `notification_log` is in Cassandra, neither of which is in the stack these specs require.
