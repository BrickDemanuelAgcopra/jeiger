# ADR-062 — The venue request console: two entry points over one booking, occupancy computed from the page, and routing rules explained rather than edited

- **Status:** Accepted
- **Date:** 2026-09-15
- **Task:** P54 · TASK-054
- **Refs:** PRD `RST-4`, `INB-1` · feature map §22, §24 · PDD §6, §8.5, §21 (`venue.request_on_send`) ·
  ADR-052 (venue bookings), ADR-059 (groups UI) · PRD §12 questions 228–232, 317–320

## Context

P44 (ADR-052) built the whole venue-booking engine and nothing a venue's staff can look at. A confirmed Date
Event opens a `venue_bookings` row, routes a **Venue request** thread into the business inbox and emails the
team a link to `/b/:id/inbox/:conversationId` — a page that rendered the thread's messages and **offered none
of PDD §8.5's three actions**. Accept, Decline and Propose time existed only as HTTP routes. Theme-product
notices landed in the same inbox and looked like customer messages. There was no calendar, so a venue could
not see what it had already agreed to.

Four facts decided the shape of the screens that fill that gap:

1. **Two permissions answer two different questions about one booking** (PRD §12 q231). `RST-4`'s three
   decisions carry `permission.reservation.manage`; the thread carries `permission.inbox.manage`. A
   Restaurant Host holds the first and not the second; Customer Service holds the second and not the first;
   Manager and Owner hold both.
2. **A booking is for a table in a building.** Which day it is on is decided by the clock on that building's
   wall, not by where the reader is.
3. **Capacity is enforced under a lock at the API**, on acceptance and nowhere else (ADR-052 §3). Anything a
   screen says about it is a view.
4. **Feature map §24 puts "Routing rules" in the Super Admin column**, and no PRD or PDD row gives a business
   editable ones.

## Decision

### 1. Two entry points to one record, each named after the permission its own routes ask for

A new **Bookings** nav node (`permission.reservation.manage`) holds the queue, the week calendar and a
booking's own page. The **Inbox** thread (`permission.inbox.manage`) gains the same `BookingCard` and the same
`BookingActions` above its messages. One card component on three screens, so a Host answering from the
calendar and a Manager answering from the thread read identical facts.

A viewer holding only the inbox permission sees the card with the buttons replaced by a sentence naming
`permission.reservation.manage` — the string their Owner has to grant. A button that 403s would be worse than
no button. `test/unit/nav.test.ts` asserts the split as a property of the shipped RBAC catalogue: Restaurant
Host is drawn Bookings and not Inbox, with no code anywhere naming either role.

Bookings is **not** the Phase-4 `reservations` node, which is the Restaurant Suite's own table book (feature
map §22 row 1). This is §22's last row: an event's venue request.

### 2. Every date is a local date in the venue's zone

`lib/booking-calendar.ts` is pure and clock-free: `startOfWeek`, `weekFromParam`, `windowOfWeek`,
`daysCovered`, `layOutWeek`. No date library — `localDateOf` and `instantOfZoned` in `@jeiger/contracts`
already solve the two DST ambiguities for the opening-hours engine, and a second implementation of that is a
second set of bugs. The week is addressed by `?week=YYYY-MM-DD` and moved with anchors, so a week is a link
and the back button steps through the weeks somebody looked at. A malformed or impossible `?week=` falls back
to this week rather than 400-ing: a calendar is somewhere people arrive from links.

A booking appears on **every local day it covers**, with the end exclusive at midnight — an overnight slot is
one booking in two columns, and a slot ending at 00:00 belongs to the evening before.

### 3. Occupancy is arithmetic over the page the screen already read

`slotsOverlap`, `placesHeldFor` and `occupancyOf` are pure functions in `packages/contracts/src/venue-booking.ts`,
exercised against a naive reference over a seeded sweep. They restate in TypeScript exactly what
`VenueBookingStore.placesHeld` does in SQL — `start < otherEnd AND end > otherStart`, accepted rows only —
because the failure worth preventing is the screen saying a party fits while the API refuses it.

No capacity route was added. The list filter is already **overlap-shaped** (`from` = slot ends after, `to` =
slot starts before), so every accepted booking overlapping any slot on screen is in the page the calendar
read. A per-booking route would be one request per row for figures the caller is holding (PRD §12 q318).

It is a **view**, not a promise: the refusal is still the API's, taken under `pg_advisory_xact_lock` at the
moment of acceptance. A venue that states no capacity gets no number rather than a zero.

### 4. Routing rules are explained, not edited

`GET /businesses/:businessId/venue-bookings/routing` answers the trigger `venue.request_on_send` resolves to
through the config ladder, the two subject types that land here and whether each is decidable, the two
permissions, and how many accounts at this business hold each — resolved by `RbacService` exactly as
`BusinessInboxService.teamOf` resolves them. Every figure moves when its source moves; a panel that hard-coded
"requests arrive when the event is confirmed" would go on saying so the day an administrator flips the key.

It is declared **before** `GET :bookingId` and a test asserts that ordering, because a literal route below a
parameterised one is never reached. It carries the permission and no `@Requires()`: a plan lapse must not hide
how a venue's inbox is wired.

Whether a business should ever _edit_ its routing is PRD §12 q317; the editable rules stay with the Super
Admin console (P55/P93).

### 5. Two narrow API additions, each on the module that owns the data

- **`EVENT_BOOKINGS.titlesFor(ids)`** — a batch title read beside `factsFor`, because a calendar draws up to a
  hundred rows and needs one string from each while `factsFor` counts participants and reads themes.
  `modules/restaurant` still reads no `events` table. The title is resolved at read time rather than stored:
  unlike the pre-order — copied at request time so the venue sees the prices the organizer saw — a corrected
  title should read as corrected. A port failure loses the labels and keeps the rows.
- **`GET /businesses/:id/inbox?subjectType=`** — `venue_booking`, `theme_notice`, or `none` for a thread with
  no subject. Sifting a page in the dashboard would return a page short by however many rows did not match,
  which renders "no venue requests" for a business that has fifteen on page two. `none` becomes `IS NULL`,
  never `= 'none'`.

### 6. `ActionForm` moved up out of `components/groups/`

P51's one-form-one-action-one-message primitive is what a venue request's Accept and Decline want too, so it
moved to `components/action-form.tsx`. Three import lines changed; no behaviour did.

## Consequences

- **The queue is this week's.** It is a filter of the calendar's page, so stepping to another week shows that
  week's outstanding requests. The alternative — a second unbounded read — would make two lists disagree
  about one booking while a decision was in flight, and would leave `occupancyOf` without one page to count
  over. The screen says so.
- **A venue whose plan lapses can still read its bookings and cannot answer them**, because the reads carry no
  `@Requires()` and the decisions do (PRD §12 q320).
- **The organizer still has no "accept the proposed time" action.** ADR-052 §3 left it that way — the
  organizer answers by changing the event — and P54 does not invent one (q229, restated at the UI as q319).
- **A theme notice offers nothing**, with a sentence saying so (q230).
- The acceptance spec drives the organizer's half through the API and the venue's half through the browser,
  and proves "organizer notified" as the two things the organizer can see: their own
  `GET /events/:id/venue-booking` reading `accepted`, and the system line in the thread they share. The email
  and push are `notification-worker`'s, which is not in the stack these specs require.

## References

- PDD §8.5 (when a venue is asked), §6 (`can()`), §21 (`venue.request_on_send`)
- PRD `RST-4`, `INB-1`; feature map §22, §24
- ADR-052 §2 (the permission split), §3 (capacity and the availability hint), §4 (the pre-order), §5 (notices)
- PRD §12 q228–q232 (P44's), q317–q320 (this task's)
