# `event` module

**PRD areas:** `EVT-*`, `HOME-4` · **Opened by:** P23 · TASK-023 · **Owned by:** P43 · TASK-043
· **Source of truth:** PDD §4, §5.2 `events`, §7 step 5, §8.1

Unified event engine, types, recurrence, venue/theme binding, participants, calendar.

## Status

**One slice: `event_drafts`, the pre-fill behind `HOME-4`.**

P23 needed `POST /events/drafts` — PDD §7 step 5, the far end of a masonry card's *Create Event ▸
Meetup Event / Date Event* — and `event_drafts` is an event-domain table. A feed module owning it
would be the boundary CLAUDE.md draws, so the module opens here and P43 inherits it. The same shape
`business` and `identity` took at P13.

## What P43 inherits

- `event_drafts` (migration `1789001600000`), `EventDraftRow`, `EventDraftStore`,
  `EventDraftService`, `EventDraftsController`, `EventDraftDataRightsContributor`.
- A draft holds a **pre-fill and nothing else**: the theme (the product), a candidate venue (its
  business, only when `VenueService.isEligibleVenue` says so), the theme's category and its
  currency. No state, no title, no start time, no participants, no cost scheme — so PDD §8.1's
  machine begins where P43 writes it rather than with a state P23 invented.
- **Converting a draft is P43's.** Write the `events` row (`created_from_product_id` from
  `from_product_id`), write one `event_themes` row per `theme_product_ids` entry, then stamp
  `converted_event_id`. `EventDraftStore` takes an `EntityManager` on every method so all three
  happen in one transaction. Stamping — rather than deleting — frees the partial unique index so
  the same person can run a second event from the same product later, and keeps the provenance.
- **No lifetime.** No document states how long an unconverted draft lives and no `event.draft_*`
  config key exists. The partial unique index bounds the table by intent rather than by traffic —
  a repeated tap is one row — and P43 sets a retention rule alongside the one it is making anyway.
  PRD §12 question 81.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `event.module.ts`, controllers, services, DTOs, entities,
  repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on
  Redis Streams. They never import this module's repository and never read its tables. Today it
  exports nothing at all: `modules/feed` reaches the draft route over HTTP, as a client does.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6). `POST /events/drafts`
  carries the selector form — `event.create.meetup` or `event.create.date`, chosen from the body —
  because the two are different capabilities and, for the Date one, Date Mode.
- Product rules belong in the `config` table (PDD §21), never as constants here.
- This module is imported by **both** `app.module.ts` and `api-worker.module.ts`, because
  `EventDraftDataRightsContributor` must exist in the process that runs the erasure job.
