# ADR-089 — Reservations, the remote waitlist and kiosk basics

**Status** Accepted · 2026-09-19 · P81 · TASK-081a
**References** PRD `RST-1` (touching `BIZ-5`, `BIZ-6`, `RST-4`, `TAX-4`, `NOT-1`) · PDD §4 (`restaurant`),
§5.2, §8.5, §8.7, §21 · feature map §22, §32, §38, §40 · ADR-052 (venue bookings and the venue lock),
ADR-054 (the bearer-token recipe), ADR-084 (settled on every touch), ADR-088 (a capability asked of the
business at the act) · PRD §12 q532–q542

## Context

Feature map §22's first two rows are a booking engine and a queue: "availability, date/time, party size,
seating preference, guaranteed area, guest details, special requests, confirm/modify/cancel, reminders,
booking links, Google/Apple Maps/social booking, credit-card hold, no-show tracking", and "join remotely,
party size, AI estimated wait, live status, place in line, SMS updates, table-ready, cancel, no-show
timeout, kiosk check-in", with shifts, inventory, capacity, seating areas, policies and partner APIs on the
business's side. Row 4 adds a kiosk. No document states a number, a status list, an availability rule or a
partner.

The repository had named some of the pieces: the `reservations` and `kiosk` feature keys (business
audience, gated by `permission.reservation.manage`), `TAX-4`'s `reservations` category eligibility, four
config rows (`reservation.interval_minutes`, `reservation.max_party_size`, `waitlist.max_parties`,
`waitlist.claim_window_minutes`), four templates catalogued as placeholders, `BIZ-5`'s Reserve and Join
Waitlist buttons keyed on taxonomy attributes (q122) — and, from P44, `venue_bookings`: an event's request
to hold the same room, decided under `pg_advisory_xact_lock` on the venue.

## Decisions

### 1. Availability is peak occupancy, per seating area and for the room

`reservation_areas` is the inventory — a name and its covers — and `reservation_shifts` are the weekly
windows a seating may _start_ in. A party of `n` fits at `start` when, over `[start, start + duration(n))`,
the **peak** number of guests in its area plus `n` stays within the area's covers, and the peak across the
whole room stays within `min(Σ active covers, venue_capacity)`. Peak rather than a sum of overlapping
bookings, because an 18:00 and a 20:00 dinner both overlap a 19:00 request without ever being in the room
together; `peakOccupancy` is a sweep line, swept in `packages/contracts` against the naive definition.

The slots a page offers and the refusal a hold gets are **one rule** (`reservationSlots` is
`reservationFit` over every start of a local date), so a time that is offered is a time that is accepted —
a property test asserts exactly that for arbitrary bookings. Slots are laid through the hours engine's own
`openingWindows`, so a DST week keeps its wall-clock times; a party's duration comes from the business's
`durations` table; an area is allocated by preference, then by sort order, and a **guaranteed** area is
refused rather than substituted.

### 2. The business's capability is asked of the business, at the act

`reservations` and `kiosk` are business keys, so the guest's routes carry **no `@Requires()`** (waived
`universal`; a kiosk's are waived `device`) and the capability is asked service-side —
`can(key)` on the owner's plan with the listing's categories and country — at the hold, again at the
confirmation, again at a modification, again at every join and every kiosk request (the P61 rule). The
`restaurant` flag gates both keys and is asked directly by the guest's side. The dashboard's routes carry
`@Requires('reservations')` (or `'kiosk'`) on everything that takes on work and **nothing** on reading,
pausing, working the book or the line, or revoking a kiosk: a lapsed plan must not trap a restaurant with
guests it cannot seat.

### 3. One room, one lock, two books

A reservation and P44's venue booking draw on the same room, so every reservation write takes **the same
advisory lock** `VenueBookingStore.lockVenue` takes, reads the holdings under it and asks the pure rule. A
reservation counts accepted venue bookings as holding the room (no area); a venue booking's acceptance adds
the reservations' peak over its slot to the places it already sums. The race is proved in the integration
suite and mutation-checked: with the lock removed, two guests both take the last table.

### 4. A hold frees itself; the terms are fixed when the table is confirmed

A `held` reservation counts against the inventory only while `hold_expires_at` is ahead of the caller's
`now`, so a lapsed hold releases its covers with no job at all; the sweep only makes the column say so. A
confirmation that finds its hold lapsed marks it `expired`, **commits**, and raises `hold_expired` outside
the transaction (the P58 rule). The business's cancellation policy is copied onto the row at confirmation,
so a later edit to its terms cannot move a booking already made (the P76 rule), and the policy's fees are
**computed and recorded, never charged**: no `MON-2` stream prices a no-show and no document says who is
paid (q537). A card hold is the SetupIntent flow commerce already has — the guest's own saved method, named
by JEIGER's id and verified through the new `CARD_HOLDS` port; no card data goes near this module.

### 5. Booking links are rows; partners are a registry with no adapter

`reservation_links` is a code and where it is posted (`website`, `google`, `apple_maps`, `instagram`,
`facebook`, `tiktok`, `email`, `other`) — that is what "Google/Apple Maps/social booking" needs, and a
booking made through one records the link. A reservation **partner** is a different thing: an adapter
registered in `ReservationPartnerRegistry`, switched on by `reservation.partner_providers`, told about
every change and able to book through `bookFromPartner` under the same inventory lock. No adapter ships,
because no document names a partner, a feed or a contract (q538).

### 6. The timers are a queue of their own, and every job carries its instant

`restaurant` holds the reminders (`reservation.reminder_offsets_minutes`, one job per offset), a notified
waitlist party's claim window and the hold sweep. Delivery re-reads the row and acts only if it still says
what the job was scheduled for; removing a job is hygiene, not the guarantee. `api-worker` alone drains it
(`RestaurantJobsModule`).

### 7. The line is first come, first served, and the estimate is a model over a heuristic

`waitlist_parties` is one row per party: `waiting → notified → seated | no_show`, or `cancelled`/`removed`.
The cap, "one live entry per account and per number" (two partial unique indexes) and who is at the head
are questions about several rows, so every write takes the venue's **waitlist** lock. A party reaching the
front is told once (`front_notified_at`); a notified party has a claim window
(`waitlist.claim_window_minutes`) after which the job records a no-show. The quoted wait at join is the
`waitlist.estimate_prompt_key` prompt through `AI_ENGINE`, bounded by `waitlist.estimate_timeout_ms`, with
**numbers only** leaving the platform; anything short of `{"minutes": n}` in range is the heuristic
(recent seating gaps, else a default pace), and the answer says which. A public summary and every live read
use the heuristic alone — a model call per page view is a cost nobody decided.

A party with no account (a kiosk walk-in, a host's addition) gets a **status link**: ADR-054's recipe, and
because only the hash is stored, each later message **re-mints** it, so the newest SMS is the one that
works (the P77 rule).

### 8. A kiosk is a device, not a person

`restaurant_kiosks` holds a name, a language and a token stored only as its SHA-256, shown once. The device
routes are `@Public()` to the JWT guard and authenticated by `KioskGuard` on `x-jeiger-kiosk-token` (added
to `REDACT_PATHS`); what the device may _do_ is re-asked per request. It joins the waitlist through the
same service the app uses and checks a booking in by its confirmation code — six characters from an
alphabet with no `0/O` or `1/I/L`, unique per business, minted under the venue lock. The screen is public,
so a check-in answers a time, a party size and an area, and no name or contact.

## Consequences

- The Restaurant Suite ships closed: the `restaurant` flag is off, no restaurant takes a booking until it
  saves settings behind `@Requires('reservations')`, and no plan grants `reservations` or `kiosk` until the
  plan builder says so.
- `BIZ-5`'s Reserve and Join Waitlist buttons are still keyed on taxonomy attributes (q122), so a
  restaurant that switches reservations on without the attribute takes bookings from a link and shows no
  button — the q530 situation, one row along (q542).
- A waitlist party the host seats does not hold reservation covers: a walk-in is seated on whatever is
  free, and tables are P97's Guest Manager (q535).
- Nothing marks a no-show automatically, and nothing charges one. The fee is on the row for a later prompt
  to collect (q534, q537).
- P81's SMS integration run found a defect older than this prompt: a seeded `deep_link_tpl` of
  `{{someUrl}}` is refused by `DeepLinkTemplateSchema` and read as **no deep link at all**, in 68 (key,
  channel) rows from P22, P42–P50, P79 and P80. P81's copy uses paths; the rest are committed as a list
  that must only shrink (q541).

## Alternatives rejected

- **`@Requires('reservations')` on the guest's routes.** Refuses every guest at the plan step: the plan
  that sells `reservations` is a business plan.
- **A sum of overlapping bookings, as the venue booking's own check uses.** Correct for an event that holds
  a room for an evening, far too strict for a restaurant that turns tables: a 19:00 request would count
  the 18:00 and the 20:00 sittings at once.
- **Table-level inventory.** Feature map §22 puts tables and floor plans in the Guest Manager row (P97,
  `RST-2`, a paid add-on). Covers per area is the smallest thing that answers "does this party fit".
- **Charging the no-show fee.** There is no stream to price it on and no document saying who is paid; a
  charge invented here would be money moved on a rule nobody wrote.
