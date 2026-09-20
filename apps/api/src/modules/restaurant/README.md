# `restaurant` module

**PRD areas:** `RST-*` · **Opened by:** P44 · TASK-044 (`RST-4`, with `EVT-4` and `INB-1` routing)
· **Reservations, waitlist and kiosk:** P81 · TASK-081a (`RST-1`) · **Rest of the suite:** P97 (Guest
Manager, the full kiosk), P98 (menus) · **Source of truth:** PDD §4, §8.5, §8.7 · **Decision records:**
ADR-052, ADR-089

Reservations, the remote waitlist and kiosk basics (P81), and — from P44 — **venue event bookings**: a
Meetup or Date Event's request to hold its slot at a registered venue, routed into the venue's inbox.
Both draw on one room, under one lock.

## Layout

| File / folder                             | What it owns                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `restaurant.store.ts`                     | The only reader of the seven `RST-1` tables; the three advisory locks                            |
| `restaurant-capabilities.service.ts`      | `can('reservations')` / `can('kiosk')` of the business, at the act, behind the `restaurant` flag |
| `reservations/reservation-inventory.*`    | Settings, shifts, areas and the room's holdings → the pure engine's context                      |
| `reservations/reservation.service.ts`     | Hold, confirm, modify, cancel, the front of house, the partner door, check-in, the timers        |
| `reservations/reservation-settings.*`     | Settings, shifts, seating areas, booking links                                                   |
| `reservations/reservation-availability.*` | What a guest may book: the options and one date's slots                                          |
| `reservations/reservation-partners.ts`    | The partner registry — no adapter ships (PRD §12 q538)                                           |
| `waitlist/waitlist.service.ts`            | The line, the SMS updates, the claim window, the status link                                     |
| `waitlist/wait-estimator.service.ts`      | The model's minutes, else the heuristic                                                          |
| `kiosk/`                                  | The device token, its guard, and what a kiosk may do                                             |
| `restaurant.jobs.ts` / `-timers.service`  | The `restaurant` queue's names, keys and delayed jobs                                            |
| `restaurant-jobs.module.ts`               | Its worker — imported by `api-worker` alone                                                      |
| `restaurant.announcer.ts`                 | `reservation.updated`, `waitlist.updated` and every notice, best-effort after commit             |
| `venue-booking.*`                         | P44: the request at the trigger, the three decisions, withdrawal, reconciliation                 |
| `restaurant-data-rights.contributor.ts`   | `AUTH-6`: cancels what is ahead, detaches the person, deletes their place in a line              |

## Rules this module holds

### Reservations and the waitlist (P81)

- **Availability is peak occupancy** — per seating area and for the room — and the slots a page offers are
  the same rule the hold asks (`reservationSlots` is `reservationFit` over a date). The rules are pure
  functions in `@jeiger/contracts`; this module locks, reads, asks, writes and announces.
- **One room, one lock.** Every reservation write takes `lockVenue` — _the same key_ P44's acceptance takes
  — and each side counts the other: a reservation counts accepted venue bookings as holding the room, and
  an acceptance adds the reservations' peak over its slot.
- **A hold frees itself.** `held` counts only while `hold_expires_at` is ahead; the sweep is bookkeeping. A
  confirmation that finds it lapsed settles it, **commits**, and raises `hold_expired` outside the
  transaction (the P58 rule).
- **The business's capability is asked of the business, at the act** (`can('reservations')`,
  `can('kiosk')`), and again at every later act; the guest's routes carry no `@Requires()`.
- **The terms are fixed at confirmation**: the policy is copied onto the row, and its fees are recorded,
  never charged (q537).
- **The line is first come, first served** under the waitlist lock, the head told once, a notified party
  timed out by a job carrying its `notified_at`. A no-account party's status link is **re-minted with every
  message** — only the hash is stored, so the newest SMS is the one that works.
- **A kiosk is a device, not a person**: a token on `x-jeiger-kiosk-token`, `@Public()` to the JWT guard,
  `KioskGuard` the whole of its authentication, and `can('kiosk')` re-asked per request.

### Venue bookings (P44)

- **The request is the platform's.** `event.confirmed` requests the venue; `event.sent` does too only when
  `venue.request_on_send` is on. One active booking per event (partial unique index).
- **Deciding** is `permission.reservation.manage` at the business, `@Requires('venue.book')` and the
  category context guard. **Seeing the thread** is `permission.inbox.manage` (social).
- **Capacity refuses only on acceptance**, counted under the venue lock — since P81 the room's reservations
  count too. Declared availability is a hint on the venue search, never a refusal.
- **Everything after a commit is best-effort**: thread line, notification, domain event.
- **Moving an event withdraws its booking** and requests again if due (PRD §12 q229).
- **`GET …/venue-bookings/routing`** explains the routing in force to P54's dashboard. It is declared
  **before** `GET :bookingId`, and a test asserts that — as `…/reservations/settings` and its siblings are
  declared before `…/reservations/:reservationId`.

## What it depends on

`EVENT_BOOKINGS` (event), `BUSINESS_THREADS` (social), `SERVICE_PROVIDERS`, `VenueService` and
`ProductService` (business), `CARD_HOLDS` (commerce), `CONTACT_VAULT` (identity), `AI_ENGINE`,
`EntitlementResolver`, `FlagsService`, `RbacService`, `NotificationsService`, `ConfigStore`,
`QueueService`, `EventBusPublisher`, `DataRightsRegistry`. It reads no other module's table.

## Composition roots

`app.module.ts` (routes, listener) and `api-worker.module.ts` (erasure, the trigger listener's consumer
group, and `RestaurantJobsModule` — the `restaurant` queue's worker, which is here and nowhere else). Not
the indexer.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `VENUE_OCCUPANCY`, `VENUE_BOOKING_FACTS`, `venue.booking.updated`,
  `reservation.updated` or `waitlist.updated`; nothing reads its tables. `ReservationService` and
  `WaitlistService` are exported for `RestaurantJobsModule` alone.
- Product rules belong in the `config` table (PDD §21), never as constants here.
