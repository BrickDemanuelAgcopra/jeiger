# ADR-179 — Venue types: a registry of what a venue is, with fields written as data

- **Status:** Accepted (owner, 2026-11-21: "I give you the discretion on the implementation as long as they
  work dynamically and controls are in place in the admin panel")
- **Date:** 2026-11-21
- **Task:** TASK-240
- **Refs:** PRD `TAX-5`, `BIZ-8`, `EVT-21`, §12 q1347 · PDD §8.5a · feature map §7, §11 ·
  `packages/contracts/src/venue-types.ts` · migration `1789012900000-VenueTypes`

## Context

A venue (`BIZ-4`) was a capacity and a price. The owner wants the Create Event form to know whether the venue
is a pickleball court, a soccer field, a function room or a hotel and to ask what that kind of venue needs;
hotels, restaurants and sports facilities to be findable as venues by what they are; and every Meetup or Date
Event to carry at least one product. The attached research describes a whole court-booking marketplace
(instant booking, shared-space conflicts, separate facility payments). JEIGER already has a request-to-book
flow (`RST-4`) and a settlement engine (`CS-8`), and its rule is the smallest design that meets the owner's
rule (keep designs simple, 2026-10-28).

## Decision

1. **A registry, not code.** `venue_types` (taxonomy module) holds each type's kind (sport / hospitality),
   unit noun, the business categories it belongs to (`category_ids`, no FK: a deleted category only stops
   matching) and two typed field lists (`facility_fields`, `event_fields`). A field is a boolean, a single or
   multiple choice, a whole number with a range and unit, or text — the five `TAX-3` attribute types. One pure
   function (`venueDetailsProblems`) validates answers on the API and in every form, so a field an
   administrator adds is rendered, required and enforced everywhere at once. Types are disabled, never deleted.
2. **Classification is opt-in and category-bounded.** A type is open to a business under one of its
   categories or beneath one (none: every venue). The venue ticks the types it offers
   (`business_venue_types`: units, facility answers). Nothing is classified automatically: a listing that did
   not agree must not receive booking requests.
3. **The event's set-up is its own row** (`event_venue_setups`), not new `events` columns — a column on
   `events` must join twelve hand-listed integration suites, and the set-up has its own life. Its type must be
   one the venue offers, or any active type for an address. A venue change is not hooked: the read reports a
   set-up whose type the venue no longer offers as none, and the next write replaces it.
4. **The venue sees it.** `EVENT_BOOKINGS.factsFor` carries the set-up as one line, which the venue request in
   the business inbox prints.
5. **The search filters after the query** (like `TAX-4` eligibility), over-fetching four-fold when a type is
   named; the OpenSearch mapping is unchanged.
6. **Product minimum at Send.** `event.min_theme_products` (default 1; 0 off) is asked when a Meetup or Date
   Event is published, never when a section saves — the form saves section by section.
7. **Flag.** `venue_types` (off) gates both writes and the form sections; reads continue when it is off.

## Consequences

- Migration `1789012900000` only adds tables, so the release before serves on after a rollback.
- Not built (q1347 lists them): instant booking and holds, shared physical space between configurations,
  resource calendars and sync, a separate facility payment, verification tiers, location-only listings,
  verified-booking reviews, tournaments.
- A Suggest-a-Date draft with no product must have one added before it is sent while the minimum is 1.
