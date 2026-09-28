# ADR-130 — The Guest Manager's floor: a table's status is what is physically true, an assignment is a link, and a seated walk-in holds covers

- **Status:** Accepted
- **Date:** 2026-09-27
- **Task:** P97a · TASK-097a
- **Refs:** PRD `RST-2`, `RST-4`, `PLAN-1` · feature map §22 rows 3 and 7, §29 · PDD §8.7, §8.8 · ADR-089
  (reservations, the waitlist and the kiosk), ADR-052 (venue bookings) · PRD §12 q535 (answered), q543,
  q866–q868

## Context

`RST-2` is one PRD row ("Guest Manager front-of-house console (tables, floor plans, shifts, guestbook,
texting, reports) — paid add-on", P2). Feature map §22 row 3 lists about twenty features and gives the
Business column only "Full FOH console". TASK-097 was split three ways: **097a**, the API core the acceptance
names (floor-plan CRUD, a table state machine, add-on gating), plus assignment, sections and q535. **097b** is
the rest of the API (guestbook, texting, to-go, shift copy, reports, POS port, the full kiosk). **097c** is the
surfaces.

P81 left two things for this task. The first is q535: a seated walk-in holds no covers, because nothing knew
which table it sat at. The second is ADR-089's rejected alternative, "table-level inventory", deferred to
the Guest Manager.

## Decision

### 1. A table's status is what is physically true of it

`TABLE_STATUSES` is `available`, `seated`, `cleaning`, `blocked` (`packages/contracts/src/guest-manager.ts`):

- `available → seated | blocked`
- `seated → cleaning | available` (a table that needs no bussing goes straight back)
- `cleaning → available`
- `blocked → available`

"Reserved" is **not** a status. A table set aside for a 21:00 booking is not reserved at noon, so a stored
"reserved" would be wrong for most of the day, or need a job to flip it. Reservation is an **assignment** with
a time, and a console derives "reserved soon" for the instant it draws.

Seating and clearing are acts on a **seating**, not on a table: a large party sits at combined tables, and
clearing frees all of them at once. The table-only acts are `block`, `unblock` and `mark_clean`. Each is
allowed only **from its own status** (`TABLE_HOST_ACTION_FROM`): `unblock` and `mark_clean` both land on
`available`, and each is the right word from exactly one place.

### 2. The add-on is a new key, asked of the owner, on setup only

- **The key.** `guest_manager` is a business-audience boolean feature key, gated by the `restaurant` flag
  and in `permission.reservation.manage`'s gates. The alternative, riding on `reservations`, would make the
  Guest Manager impossible to sell separately, and "paid add-on" says it is sold separately. It ships granted
  by no plan.
- **Per location.** It cannot be sold per location. Plans belong to accounts, and `addons_json` is metadata
  the resolver never reads (q867).
- **What is gated.** `@Requires('guest_manager')` sits on what **takes the add-on on**: creating or changing a
  floor plan, a section or a table, and setting tables aside.
- **The owner check.** The same key is asked **of the owner's plan** in the service
  (`RestaurantCapabilities.assertGuestManager`), because `@Requires` resolves the _caller's_ plans and a host
  holds none of their own (q868).
- **What is not gated.** Reading the floor, seating, clearing, courses, blocking, releasing a table and
  archiving carry no gate (ADR-089 §2): a lapsed add-on must not trap a floor full of guests.

### 3. One lock order across both books and the floor

The order is: the venue (`RestaurantStore.lockVenue`, the key P44's acceptance takes), then the booking or
seating row, then the tables in id order, then the waitlist lock.

`confirm` used to lock the reservation row **before** `place` took the venue, while `modify` took the venue
first. That is two orders for one pair of locks. The floor's seating would have added a third path, so
`confirm` now takes the venue first; the transaction-scoped advisory lock lets `place` take it again.

The integration race showed which lock does which job:

- The **table row lock** (`FOR UPDATE`) serialises two claims on one table. With only the venue lock removed,
  the race still ended one-and-one.
- The **venue lock** serialises the room's capacity.
- The mutation check removes both, and the test then sees two assignments.

### 4. An assignment stores the link and nothing else

`table_assignments` is `(table, subject_type, subject_id)`. The slot, the party and whether the booking still
stands are read **from the booking's owner** every time: `RestaurantStore.reservationWindows` (a hold only
while unexpired) and `VenueBookingStore.acceptedWindows` (only while accepted), in `TableCommitments`.

A cancelled, expired, no-show, completed or declined booking simply stops answering, so its tables free
themselves. There is no job, and no hook in each of the half-dozen places a booking can end. The one case this
cannot cover is a **moved** booking: its new slot could overlap another booking on the same table. So
`ReservationService.modify` drops its links in the same transaction when the slot or the party changes, and
the host sets it again.

A **room** is every live table of one floor plan, set aside for an accepted venue booking with no covers
question (`partySize: null`). P44 accepted it against the room's capacity, not against its tables.

### 5. A seated party with no reservation holds covers (q535)

An open seating of a walk-in or a waitlist party holds its party in its tables' shared area (else the room),
from `seated_at` until `expected_end_at`. That end is the business's `durations` rule for the size, or its
longest rule beyond every rule, fixed when the party sat down. It never holds less than "still here now".

A reservation's seating adds nothing, because the reservation row already holds. Both P81's holdings and
P44's acceptance count these holdings (`openSeatingHoldings`, one contracts function). A business that keeps
no tables has no seatings, so its availability is P81's answer exactly.

### 6. One transaction moves the floor and the party; the fit is decided first

Seating a reservation calls `ReservationService.applyHostAction`, and seating a waitlist party calls
`WaitlistService.departIn`. Both are the in-transaction halves the host's own routes now also use; their
`after…` halves send the notices after commit. Clearing a reservation completes it, and P85d's survey is
scheduled by the same after-half.

The seat's fit (tables available, covers enough) is asked **before** either transition runs. A refusal
therefore needs no rollback to be honest, and the unit fakes, which have no rollback, see the same state
PostgreSQL does.

The course belongs to the seating (a party at combined tables has one course). Its vocabulary is the
`guest_manager.course_statuses` config row, because no document names the courses (q866).

### 7. No TypeORM entities for the floor's tables

`guest-manager.store.ts` is parameterised SQL mapped by hand, the way P88a's broadcast recipients and P89a's
analytics facts are kept. Every read is a projection (a table with its open seating, a seating with its
tables). An entity would only add an identity map that deduplicates by primary key (q681).

## Consequences

- The floor ships closed three times over: the `restaurant` flag is off, no plan grants `guest_manager`, and
  a restaurant with no floor plan has no tables to seat at. Availability for every restaurant that never uses
  the Guest Manager is unchanged.
- `table_seatings` names a reservation or a waitlist party, never a person. `AUTH-6` forgets the staff columns
  (`seated_by`, `cleared_by`, `created_by`, `updated_by`, a section's server) and keeps the seating as a count
  (`ON DELETE SET NULL` from the deleted waitlist party).
- The four new catalogues behind CHECKs (`TABLE_STATUSES`, `TABLE_SHAPES`, `SEATING_PARTY_KINDS`,
  `TABLE_ASSIGNMENT_SUBJECTS`) are in `check-catalogues.snapshot.json`, so none of them can change without a
  migration.
- 097b adds what reads these rows (guestbook, visit notes, reports, texting, host sync) without changing them.
  097c draws them.

## Alternatives rejected

- **A stored `reserved` status**, flipped by a job before each booking. It is wrong for most of the day, and a
  missed job leaves a table unseatable.
- **Copying a booking's slot onto its assignment.** Every change and end of a booking would then need a hook
  here, in `reservations`, `venue-booking` and the sweeps. Reading the owner's live window is one query.
- **Seating that consumes nothing (P81's default, kept).** Once tables exist, a walk-in at a table is
  demonstrably in the room; offering its covers to a phone booking double-books the evening.
- **`reservations` as the add-on's key.** It cannot be sold separately, which contradicts "paid add-on".
