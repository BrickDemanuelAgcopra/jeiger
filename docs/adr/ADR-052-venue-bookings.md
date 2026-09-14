# ADR-052 — Venue bookings are the Restaurant Suite's rows, requested by the platform at PDD §8.5's trigger, routed into the inbox through a port, and capacity is a sum held under a venue lock

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P44 · TASK-044
- **Refs:** PRD `EVT-4`, `RST-4`, `INB-1`, `BIZ-5`, `BIZ-6` · PDD §4, §5.2, §6, §8.5, §11, §12,
  §21 (`venue.request_on_send`) · feature map §9, §11, §22, §24, §32, §38 · ADR-031 (social
  graph and messaging) · ADR-051 (event core) · PRD §12 questions 228–233 ·
  `apps/api/src/modules/restaurant/README.md`

## Context

P43 let an organizer put a registered business on an event as its venue, checked by
`VenueService.isEligibleVenue`, and nothing followed: the venue was never asked, no capacity
was held, and the products used as the theme were never mentioned to anyone. P24 built the
business inbox — a `user_business` conversation whose business side is everyone holding
`permission.inbox.manage` at the business — and left "venue and theme-product requests route
here" to P44. `event.sent` and `event.confirmed` are catalogued domain events that P45–P47's
state machine will publish. The venue search an event form runs was still PostgreSQL.

Four placements had to be decided: which module owns the booking, how a module that may not
write `conversations` puts a thread in the inbox, how capacity is enforced across rows, and
where the organizer's `venue.book` is asked when nobody requests a booking over HTTP.

## Decision

### 1. `modules/restaurant` owns `venue_bookings`

PDD §4 lists "venue bookings" under `restaurant`, and `RST-4` is the Restaurant Suite's
requirement; the social README's earlier note that routing would live in `modules/event` is
corrected. The module is opened ahead of P81 with only this slice. It reads nothing it does not
own, through three narrow ports:

- **`EVENT_BOOKINGS`** (`modules/event`, now `@Global()` for this one export) answers an event's
  kind, status, §8.1 state, title, organizer, venue, slot, **party size** (the organizer plus
  participants who have not rejected) and theme product ids — never a contact.
- **`BUSINESS_THREADS`** (`modules/social`) opens a `user_business` thread about a subject
  (`subject_type`/`subject_id`, unique by the existing `conversations_subject_key`), writes
  `system` lines into it, and names the inbox team. The business side is built by
  `BusinessInboxService.participantsFor`, so **a Manager is on a venue request and a Billing
  Only account is not** — the same rule as a customer's own message.
- **`VENUE_OCCUPANCY`** is the reverse direction: `modules/business` defines it and
  `modules/restaurant` answers it, for the search's availability hint. `@Optional()` in the
  process without the restaurant module.

`ConversationResponse` gains `subjectType`/`subjectId` so the dashboard renders Accept /
Decline / Propose time on a `venue_booking` thread and nothing on a `theme_notice`.

### 2. The request is the platform's; the three decisions are gated routes

`VenueBookingTriggerListener` consumes four events. `event.sent` requests the venue only when
`venue.request_on_send` is on; `event.confirmed` always requests it, which is a no-op when it
was already asked at send (one active booking per event, by partial unique index). The venue
answers on `POST /businesses/:businessId/venue-bookings/:bookingId/{accept,decline,propose-time}`,
each carrying **`@RequiresPermission('permission.reservation.manage', { scopeParam })`**,
**`@Requires('venue.book')`** and the class-level `@WithBusinessCategoryContext()` so PDD §6
step 3 sees the listing's categories. Reads carry the permission only. Every decision is one
transaction, one `system` line, one `events.venue_booking_decision` to the organizer and one
`venue.booking.updated`. The organizer reads `GET /events/:eventId/venue-booking`.

The organizer's half of `venue.book` is asked **when the venue is chosen**: `EventService`
create (including a draft's preselected venue) and edit call
`EventCapabilities.assertVenueBooking` with the venue's categories, refusing in the pipeline's
own shape.

### 3. Capacity is a sum, held under a venue-scoped advisory lock; availability is a hint

`venue_bookings` columns are the prompt's, with `proposed_slot` as a start/end pair and
`conversation_id`, `decided_by`, `decided_at` added. `capacity_blocked = (status = 'accepted')`
is a `CHECK`. The capacity rule — accepted parties overlapping `[slot_start, slot_end)`, plus
this one, fit in `businesses.venue_capacity` — is a sum across rows against another module's
column, which no constraint can express. `decide('accept')` therefore takes
`pg_advisory_xact_lock(hashtextextended(business_id, 0))`, then the booking row lock, then
counts and writes. The integration test pauses the first acceptance between its count and its
write and proves the second is refused with `capacity`; with the lock removed, both commit.

`BIZ-4`'s declared availability (windows, blackouts, notice, horizon) is evaluated by the pure
`evaluateVenueAvailability` and shown as a **hint** on the venue search, never used to refuse:
`EVT-4` says the business confirms availability itself (q232).

A booking whose event is cancelled or archived is withdrawn; one whose venue or slot changes is
withdrawn and requested again if the event is past its trigger point (q229). The organizer
answers a proposed time by changing the event.

### 4. The pre-order is the venue's own themed products, one of each

`preorder_json` lists the themed products whose business is the venue, with the catalogue price
and currency at request time and `quantity: 1` (q228).

### 5. A theme-product notice is a notice

Every _other_ business whose product is a theme gets one `venue_theme_notices` row and one
`theme_notice` thread with no actions, plus `business.theme_product_used`, at the same trigger
(q230).

### 6. Venue search runs on `business_index`

`modules/search` exports `VENUE_INDEX`, an id-only venue query (venue-capable term, capacity
range, category, radius, the shared typo-tolerant text clause). `VenueService.search` hydrates
the ids from `businesses`, re-applies category eligibility through `ModeEligibilityRegistry`,
and falls back to its PostgreSQL query if the index throws. `VenueSearchQuery` gains
`startsAt`, `durationMin` and `partySize`; each result gains `availability`.

### 7. "Create Event here" renders only on a bookable venue

The public business response gains `venueBookable` (`isEligibleVenue`), and `BIZ-5`'s
`create_event` precondition becomes a single `venue` kind — a bookable venue _and_ a `can()`
allow for either event kind.

### 8. Event-bus boot ordering (found, not planned)

Adding the four-stream trigger consumer made `api-core` boot exceed two minutes: every consumer
shares the `streams` connection and each started loop parks it on `XREADGROUP … BLOCK`, so a
group created after the first loop queued behind all of them. `EventBusRegistry` now creates
every group before starting any loop. The steady-state latency this sharing implies is q233.

## Consequences

- Nothing publishes `event.sent`/`event.confirmed` until P45–P47; the consumer is live and tested
  against the matrix, and bookings begin the day the state machine ships.
- `venue.booking.updated` is available to P45 (estimated cost), P54 (bookings calendar) and P92
  (commissions).
- A Restaurant Host can decide from the calendar without being on the thread (q231).
- Two more `@Global()` exports exist (`EVENT_BOOKINGS`, `VENUE_OCCUPANCY`), each a narrow port.

## References

`apps/api/src/modules/restaurant/*`, `apps/api/src/migrations/1789002600000-CreateVenueBookings.ts`,
`apps/api/src/modules/event/bookings/*`, `apps/api/src/modules/social/inbox/business-threads.*`,
`apps/api/src/modules/search/query/venue-index.*`, `apps/api/src/modules/business/venue/*`,
`packages/contracts/src/venue-booking.ts`, `packages/contracts/src/business-actions.ts`.
