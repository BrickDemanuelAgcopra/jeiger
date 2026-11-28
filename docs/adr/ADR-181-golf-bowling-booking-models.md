# ADR-181 — Golf courses and bowling centers on the venue booking model

- **Status:** Accepted (working defaults, owner research 2026-11-24; the owner may change them)
- **Date:** 2026-11-24
- **Tasks:** TASK-243a–o
- **Refs:** PRD `RST-6`, `RST-7`, §12 q1350 · PDD §8.5c · ADR-179, ADR-180, ADR-052

## Context

The owner attached research on golf course and bowling center booking and asked how to add both to venue
hosting "without conflict to what already exists", then ship. The research names four booking models
(exclusive resource by time, capacity at a scheduled start, session/package, managed event allocation), keeps
the four booking modes (instant, request, external, location only), and lists owner/customer forms, charge
bases, exceptions, dashboards and a delivery order: bowling first, then standard golf tee times, then group
events, then advanced operations.

What already exists (ADR-179, ADR-180):

| Research concept                                                                       | JEIGER today                                                                                    |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Venue identity, verification, contacts, photos, payouts                                | Business listing, `BIZ-9` tiers, `PAYOUT_ACCOUNTS`                                              |
| Bookable resource kinds with their own form fields                                     | `venue_types` registry (facility + event fields as data)                                        |
| Exclusive resource by time                                                             | Units over spaces of cells, `venue_cell_holds` exclusion constraint (`RST-5`)                   |
| Instant booking / request to book / location only                                      | `EVT-22` holds, `RST-4` requests, `BIZ-10` places                                               |
| Hold, then pay, then confirm                                                           | `held` booking, `venue.hold_minutes`, facility payment (TASK-241d)                              |
| Organizer pays the venue once; participants repay the organizer; platform fee separate | Facility payment → settlement payee = organizer (`CS-8`), fee stream `commission_venue_booking` |
| Verified reviews after the visit                                                       | `REV-4`                                                                                         |

So the three financial relationships the research insists on are already separate, and **"players joining the
organizer's event fill places the organizer bought" is already the model**: a venue booking belongs to one
event, and RSVPs never touch venue inventory.

## Decision

1. **Bowling is the court model plus three offer rules (TASK-243b), no new table.** A lane bank is a space
   whose cells are the lanes in physical order; a lane is a one-cell unit; a competition pair is a unit over
   two neighbouring cells, which the exclusion constraint already makes conflict with either lane. Each offer
   (`business_venue_types`) gains:
   - `turnaround_minutes` (0–240): the cell holds cover `[start, end + turnaround)`, so the turnaround buffer is
     refused by the same constraint. The booking's slot (what the organizer and the calendar read) is unchanged.
   - `max_per_unit` (null or 1–100): units needed = max(what the set-up asks, ⌈party ÷ max_per_unit⌉) — the
     research's ⌈8 ÷ 6⌉ = 2. Only the capacity floor: allocation still applies adjacency and the constraint.
   - `adjacency` (`none` | `preferred` | `required`): a multi-unit pick chooses units in one space whose cells
     form one contiguous run. `required` refuses (`unit_taken`) when no run is free — the form then offers
     a request, which is the research's "ask for consent to split"; `preferred` falls back to any free units.
     The pure `pickVenueUnits` (contracts) gains the adjacency option, so the hold, the acceptance and the
     calendar answer with one predicate.
2. **Golf and bowling are venue types, seeded as data (TASK-243a).** "Golf course" (unit noun _tee time_) and
   "Bowling center" (unit noun _lane_) join the registry with the research's facility and event fields
   (holes, carts, caddies, rentals, dress code; lanes, bumpers, shoes, party room…), tied to two new
   sports categories (`golf-courses`, `bowling-alleys`). Every field stays the administrator's to edit. They
   are a separate seed list so the TASK-240 migration never inserts them on a fresh database before their
   categories exist.
3. **Golf tee times are a capacity model, not an exclusive resource (TASK-243c).** A round is never a
   four-hour exclusive rental of the course. `venue_tee_sheets` (one per golf offer) states the local first and
   last tee time, the interval, the days, players per tee time, the smallest booking, holes products and the
   pairing policy (`open` | `exclusive_option` | `exclusive_only`); tee-time instances are **derived** from the
   sheet in the listing's zone, never stored; closures and blocks are rows. A booking holds
   `venue_tee_places(booking_id, tee_time, places, exclusive)`; capacity is checked by summing live places
   **under the venue advisory lock** (a rule that sums across rows, ADR-052) — an exclusion constraint cannot
   express "≤ 4 players". "Book two places" and "Reserve an exclusive group" are distinct choices; an exclusive
   group takes every place and is offered only when the sheet's policy allows. The facility payment gains a
   per-player basis (`places × price`). TASK-243c sold standard starts only; the turn and back-nine starts came with
   TASK-243j, crossover with TASK-243k and shotgun starts with TASK-243l (Consequences).
4. **Request an outing / Plan a party are requests, not new modes (TASK-243e).** They are request-to-book
   (`RST-4`) with the type's event fields (expected golfers, format, tee times wanted; bowlers, party room,
   catering), plus a quote with a deposit schedule. A request for more players than one tee time holds goes
   to this workflow rather than silently creating unrelated reservations.
5. **Not adopted now, each its own task:** priced extras with stock over the period of use (shoes, carts,
   clubs — 243d), rain-check entitlements (243f), an external booking link mode (243g), sport-specific review
   criteria (243h); TASK-243i split the rest: 9/18 routes (243j), crossover (243k), shotgun (243l), league billing
   (243m), a bowling waitlist (243n), session extensions (243o), dynamic venue pricing (243p) and scoring/tee-sheet/POS
   integrations (243q). No
   integration with GolfNow, Lightspeed, AlleyTrak or a scoring system is promised before its commercial
   access is validated.

## Consequences

- TASK-243a/b add rows and columns only (`ADD COLUMN … DEFAULT`, `INSERT … ON CONFLICT DO NOTHING`); the release
  before reads none of them, so `helm rollback` serves on. A booking held with a turnaround keeps its longer
  cell hold after a rollback, which only errs toward refusing an overlap.
- Everything ships behind the existing flags (`venue_types`, `venue_units`, `venue_instant_book`); the lane
  rules default to the old behaviour (0 minutes, no per-lane cap, `none`), so no existing venue changes.
- Golf needs its own tables, its own refusals and a tee-sheet screen (TASK-243c, flag `venue_tee_sheets`).
  Shipped as two migrations: the sheet and its blocks (keyed by the offer) and `venue_tee_places` (keyed by
  the booking alone, so the suites that hand-list the booking migrations take it without the offer tables).
  A golf request accepted at one of the sheet's tee times takes its places too; one accepted off the sheet,
  or for more players than a tee time holds (an outing, TASK-243e), counts nothing — the course decided it
  by hand.
- Priced extras (TASK-243d, flag `venue_extras`) are two migrations on the same split: `venue_extras` keyed by the
  offer, and `venue_booking_extras` keyed by the booking alone with no foreign key to the extra, so a line keeps its
  copied terms after the extra is edited or deleted. Stock is peak concurrent use over the booking's slot, counted
  under the venue advisory lock, never a sum of overlapping rows. Only an instant hold takes extras; a request
  accepted by the venue carries none (the venue adds them by hand), which a later task may change.
- Quotes (TASK-243e, flag `venue_quotes`) keep §4's shape: a quote is an answer to a request, never a booking mode,
  and accepting it runs the venue's own acceptance, so no second path to `accepted` exists. One payment per booking
  stays (`UNIQUE (booking_id)`): the accepted quote's deposit is that payment, and the balance date is said, not
  collected — collecting it needs a second payment row per booking, a later decision. A party room is a priced line
  with its own interval; it is not held as inventory beside the lanes until a venue lays the room out as a unit.
- Rain checks (TASK-243f, flag `venue_rain_checks`) are a credit, not a payment: `venue_rain_checks` keyed by the booking
  they were issued for, held by its organizer, worth money, places or minutes, with redemptions as rows under the
  check's lock. A closure issues one per booking it reached, at most one per booking and kind. They never become cash:
  a refunded booking gets none and a check whose booking is refunded is void. Redeeming one records the credit
  against the later booking and does not reduce that booking's facility payment, which needs a payment that can be
  reduced before its card step — a later decision. Lost lane time is the same record in minutes.
- External booking (TASK-243g, flag `venue_external_booking`) is two columns on the offer, not a fifth listing mode: the
  research's "external" is per bookable thing (a club may take court bookings here and tee times on its own site), so
  `business_venue_modes` keeps `bookable` | `location_only`. The link is vetted by one contracts rule the write, the
  dashboard and the phone share; an external offer is never held or requested, so no payment row can exist for it.
  "Integration unavailable" is a mark the venue sets, not a probe — JEIGER integrates with no venue system yet (§5) —
  and it withdraws instant booking by reading the offer as not instant, so clearing it restores the offer unchanged.
- Sport review criteria (TASK-243h, flag `reviews_sport_criteria`) are a catalogue in contracts keyed by the seeded venue type
  (`golf-course`, `bowling-center`), not admin-edited data: the research names the lists, and a criterion an administrator
  added would have no translation and no CHECK. Ratings are their own table keyed by the review (`review_criteria_ratings`),
  so the suites borrowing `reviews` need nothing. Eligibility is the booking module's answer through the existing
  `ReviewVerificationRegistry` (an optional `criteriaFor`), never the writer's claim: a finished booking opens the set and is
  "played"; a cancelled one opens staff and booking accuracy only, so service feedback never reads as a round played. The
  criteria are the venue's — an organizer is reviewed as an event or group, which never takes them. Per-criterion averages
  on the listing's summary are left for a later decision.
- The turn (TASK-243j) is one nullable column on the sheet and two on the places, not a second places table: a round is
  still one row per booking (`UNIQUE (booking_id)` holds), recording where it starts and, for 18 holes from hole 1, the
  back-nine tee time it reaches (the turn rounded up to the interval, so it is a tee time the back nine sells). Capacity
  at a back-nine tee time counts both, under the same venue lock, by one contracts rule (`teeRouteFit`). Back-nine starts
  are 9-hole rounds only; 18 holes from hole 10 is crossover (TASK-243k). After a rollback the release before counts a
  back-nine row at its tee time as a front start and does not count a turn — erring toward refusing at the front, and
  toward overfilling the back nine only through bookings that release itself takes.
- Crossover (TASK-243k) is one switch on the sheet, needing the turn. A round from hole 10 is the same row shape with
  `start_nine = 'back'`; its turn is on the front nine because a turn is always on the other nine, so no column says
  where it turns. The release before reads every turn as a back-nine one: after a rollback a crossing round is counted
  at hole 10 instead of hole 1, so the front-nine tee time it crosses to may be sold once more until the course clears
  the switch.
- A shotgun start (TASK-243l) is an outing quote's `shotgun` (the round and the groups per starting hole), never a
  booking mode: its acceptance writes a `shotgun` tee block over the round's length — the turn once per nine — so
  the derived tee times disappear exactly as for a tournament. The block is keyed by the booking, so a retried
  acceptance writes one. The release before reads the reason as `other` and still closes the window. A tee time
  before the window whose 18-hole round would turn into it is not refused (only starts are blocked), and a
  cancelled outing leaves its block for the course to remove.
- League billing (TASK-243m, q1351) is not a new booking kind: a league is a weekly, counted event series whose
  every occurrence is an ordinary instant booking with its own facility payment, so the calendar, the payout,
  rain checks and reviews treat each week as a booking. What is new is who pays and when — off-session on the
  organizer's saved card at a fixed lead before each week, a set number of times — and that a league week is
  never withdrawn for being unpaid (the owner: a missed week is still paid; a failed charge leaves the week
  unpaid). Two tables keyed by the series and the booking, so nothing is added to `events` or
  `venue_bookings`. After a rollback the weeks already booked stand as instant bookings and the older release
  withdraws any left unpaid at its due instant; nothing more is booked or charged.
- Session extensions (TASK-243o, q1430, q1431) lengthen a booking in place rather than re-booking it: the
  booking's own cell holds take the extra minutes under the venue lock, so the existing exclusion constraint
  decides with no pre-check to race, the same units are kept, and no other booking can move. The extra time is
  priced at the facility payment's fixed terms; a payment already paid is not reopened (one payment per
  booking) and the amount is recorded as owed at the venue. After a rollback an extended booking keeps its
  longer slot, and the older release withdraws it as a moved slot the next time its event is edited.
- The lane waitlist (TASK-243n, q1460–q1464) offers a freed lane as an ordinary `held` booking for the head of
  the line, held for a short claim window, rather than as a reservation of its own: every reader of the venue's
  book (the calendar, the hold, the exclusion constraint) already counts a hold, so an offered lane cannot be
  taken by a walk-up and a lane another hold still has can never be offered. Claiming is an ordinary hold; an
  unclaimed offer lapses as a hold does and the same pass offers the lanes on. Triggered by the booking's own
  domain event, never by the paths that free lanes, so no booking write learns about the line.
