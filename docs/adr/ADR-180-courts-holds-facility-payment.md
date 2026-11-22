# ADR-180 — Courts over shared spaces, instant holds, a prepaid court, tiers, places and verified reviews

- **Status:** Accepted (owner, 2026-11-22: seven tasks behind their own flags; the organizer prepays a priced
  court; instant booking only for a verified venue that opts in)
- **Date:** 2026-11-22
- **Tasks:** TASK-241a–g (TASK-241h: mobile)
- **Refs:** PRD `RST-5`, `EVT-22`, `BIZ-9`, `BIZ-10`, `REV-4`, §12 q1348 · PDD §8.5b · ADR-052, ADR-179, ADR-089

## Context

ADR-179 shipped venue types and listed what it did not adopt from the owner's court-marketplace research. The
owner asked for those items, keeping request-to-book (`RST-4`) and settlement (`CS-8`) as they are. Research
into ClubSpark, Playtomic, Skedda, Spacebring, LibCal, Peerspace, Airbnb, Booking.com, Google Business Profile
and Stripe Connect decided the shapes below.

## Decision

1. **Units over spaces made of cells (241a/b).** Every linked-resource product models a sub-space as its own
   resource linked to what it overlaps. We store the overlap as data: a space has `cells`, a unit covers a set
   of them (gym of 4: full = {1..4}, half A = {1,2}, pickleball 1 = {1}). Units are rows, retired never
   deleted, created from `business_venue_types.units` when the venue lays nothing out.
2. **The database refuses a conflict.** One `venue_cell_holds` row per held cell under
   `EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)`; never check-then-insert. `cell_key` is the point
   range `[cell_base * 64 + cell, +1)` of a space-unique `cell_base`, because the range GiST class is built
   in: `btree_gist` would need a superuser on every environment, and migrations here never create extensions. The venue
   advisory lock (ADR-052) still orders writers, and the people capacity rule (q232) is unchanged. The pure
   `freeVenueUnits` answers both the calendar and the refusal.
3. **A hold is a booking in `held`.** Not a second table: the active-booking unique index, the inbox thread and
   the event facts already key on the booking. A hold expires by being read; because an exclusion constraint
   cannot see `now()`, lapsed cell holds are **deleted under the venue lock before an insert**.
4. **Instant booking is an offer setting**, open only at `venue.instant_book_min_tier` (default `verified`),
   with Peerspace's minimum-notice fallback to a request.
5. **The organizer prepays a priced court** (units × hours × `unit_price_minor`) through the ticket
   arrangement (TASK-086b); Send waits for it; the settlement's payee becomes the organizer so the venue is
   paid once and participants repay whoever paid.
6. **Tiers are derived** from the claim and verification columns, never stored. **A place is not a venue**:
   a listing marked `location_only` (`business_venue_modes`, its own table) or an unclaimed listing while
   tiers are on reads as not bookable: the event may still be held there, and no request, hold or payment
   is ever made to it.
7. **A review is labelled, not refused**, when its writer has a finished booking at the venue; refusing the
   rest is a config switch that ships off.

## Consequences

- Migrations from `1789013000000` only add tables, columns or widen CHECKs; a rollback serves on.
- No extension is needed (the cell key is an `int8range`). The court payment, venue modes and review labels
  each live in their own table, so no suite that hand-lists `businesses`, `events` or `reviews` changes.
- Send waits for a court payment through `EventPublishGuardRegistry` (event module), which other modules
  may contribute a refusal to.
- Not built: external calendar sync per court, tournaments, mobile screens (TASK-241h).
