# `restaurant` module

**PRD areas:** `RST-*` · **Opened by:** P44 · TASK-044 (`RST-4`, with `EVT-4` and `INB-1` routing)
· **Rest of the suite:** P81 · TASK-081 · **Source of truth:** PDD §4, §8.5 · **Decision record:**
ADR-052

Reservations, waitlist, Guest Manager, kiosk, menus (P81) — and, from P44, **venue event
bookings**: a Meetup or Date Event's request to hold its slot at a registered venue, routed into
the venue's inbox, with capacity blocked on acceptance and the themed products pre-ordered.

## Layout

| File                                    | What it owns                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| `venue-booking.service.ts`              | The request at the trigger, the three decisions, withdrawal, reconciliation after an edit    |
| `venue-booking.store.ts`                | The only reader of `venue_bookings` / `venue_theme_notices`; the venue lock and overlap sum  |
| `venue-booking-trigger.listener.ts`     | `event.sent`, `event.confirmed`, `event.updated`, `event.cancelled`                          |
| `theme-notice.service.ts`               | One `theme_notice` thread per event per business whose products are the theme                |
| `venue-bookings.controller.ts`          | `GET/POST /businesses/:businessId/venue-bookings[/:bookingId/{accept,decline,propose-time}]` |
| `event-venue-booking.controller.ts`     | `GET /events/:eventId/venue-booking` (organizer only)                                        |
| `venue-occupancy.provider.ts`           | Answers `VENUE_OCCUPANCY` for the venue search's availability hint                           |
| `venue-booking.events.ts`               | `venue.booking.updated`                                                                      |
| `restaurant-data-rights.contributor.ts` | `AUTH-6`: forgets `decided_by`, keeps the decision                                           |

## Rules this module holds

- **The request is the platform's.** `event.confirmed` requests the venue; `event.sent` does too
  only when `venue.request_on_send` is on. One active booking per event (partial unique index).
- **Deciding** is `permission.reservation.manage` at the business, `@Requires('venue.book')` and
  the category context guard. **Seeing the thread** is `permission.inbox.manage` (social).
- **Capacity refuses only on acceptance**, counted under `pg_advisory_xact_lock` on the venue.
  Declared availability is a hint on the venue search, never a refusal.
- **Everything after a commit is best-effort**: thread line, notification, domain event.
- **Moving an event withdraws its booking** and requests again if due (PRD §12 q229).
- **A booking read carries its event's title** (`BookingWithEvent`), resolved through
  `EVENT_BOOKINGS.titlesFor` one batch per page — not a column, because a corrected title should read
  as corrected, and because this module may not read `events`. A port failure loses the labels and
  keeps the rows.
- **`GET …/venue-bookings/routing`** explains the routing in force to P54's dashboard: the trigger
  from `venue.request_on_send`, the two subject types, the two permissions and how many accounts hold
  each (`RbacService`, the same resolution `BusinessInboxService.teamOf` uses). Read-only — feature
  map §24 puts the _rules_ in the Super Admin console (PRD §12 q317). It is declared **before**
  `GET :bookingId`, and a test asserts that: a literal route below a parameterised one is never
  reached.

## What it depends on

`EVENT_BOOKINGS` (event), `BUSINESS_THREADS` (social), `VenueService` and `ProductService`
(business), `NotificationsService`, `ConfigStore`, `RbacService`, `EventBusPublisher`,
`DataRightsRegistry`. It reads no other module's table.

## Composition roots

`app.module.ts` (routes, listener) and `api-worker.module.ts` (erasure; the listener shares the
consumer group). Not the indexer.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `VENUE_OCCUPANCY`, `VENUE_BOOKING_FACTS` (P77: the event's newest booking and
  its status, for the settlement's payout and deposit rules) or `venue.booking.updated`; nothing reads its tables.
- Product rules belong in the `config` table (PDD §21), never as constants here.
