# ADR-039 — The nine operational Super Admin sections, and the three reads they needed

**Status:** Accepted · **Date:** 2026-09-11 · **Prompt:** P32 · TASK-032
**Requirements:** `TAX-1`–`TAX-4`, `PROF-3`, `GEO-1`, `GEO-2`, `BIZ-1`–`BIZ-7`, `HOME-6`, `HOME-7`,
`REV-1`, `COL-1`, `MED-1`, `TS-1`, `TS-2`, `PLAN-1`, `PLAN-2`, `NOT-1`, `CFG-2` ·
feature map §2, §3, §7, §8, §16, §29, §32, §35, §40

## Context

ADR-038 built the console's shell, its four-check gate and three of feature map §40's twenty-eight
sections. The other twenty-five rendered "planned in TASK-nnn". Nine of them — Profiles, Locations,
Businesses, Home Feed, Content, Subscriptions, Trust & Safety, Notifications — describe work that
already had a finished `@AdminOnly()` API behind it since P15–P27 and no screen at all, which meant
every Phase-1 back-office act was a `psql` session.

This prompt builds those nine: 46 routes, 38 of them §40 leaf nodes.

## Decisions

### 1. `built` became a set, and a child may name a task its section does not

`nav.ts` had `built = task === THIS_TASK`. That is correct for exactly one prompt and wrong for
every one after it: the moment a second task built anything, the first task's console would have
gone back to rendering placeholders. It is now `task ∈ BUILT_TASKS`.

The second half matters more. A §40 section is rarely one prompt's work, and the catalogue now lets
a **child** override its section's task — ten of them do. _Content ▸ Q&A_ is P83's RAG, _Business
Posts_ is P82's page upgrades, _Talk_ is P88's forum; _Subscriptions ▸ Consumables_ is P68's coin
wallet and _Lifetime Plans_ is P92's renewal rule; _Trust & Safety ▸ Verification_ is P74's identity
queue, which is emphatically not this task's business-licence queue.

Filing those under TASK-032 because their section is would have shipped ten empty tables. On a
moderation console an empty table reads as "nobody has ever posted anything" — the one thing it
must never say by accident.

### 2. Three API reads were added, and each closes a gap the console made visible

- **`GET /admin/business-submissions/:id/duplicates`** (`BIZ-2`). A submission row carries
  `duplicate_of_id` and `duplicate_score` — an id and a number, written once at intake. The console
  needs the _working_: which listings, how alike, how far apart, whether the phone matched.
  `DuplicateDetectionService.scoreAgainst`'s own comment had claimed since P19 that it was "what
  `/admin/business-submissions/:id` uses", and nothing called it. The new route scores **every**
  candidate at _today's_ thresholds and marks the one the row remembers, so a rule change and a data
  change are distinguishable. `distinct` candidates are included: "we looked at these eleven and
  none matched" is what lets somebody approve with confidence.
- **`GET /admin/feed/card-actions`** (`HOME-6`). The seven `HOME-2` counters live in
  `product_stats`, which `modules/business` owns, so the feed asks through `PRODUCT_FEED` — the same
  port and the same reason as the featured list. Totals are over every product with a stats row
  whatever its status: a like on a since-archived product still happened, and a total that excluded
  it would reconcile with nothing.
- **`?venueCapable=` and `?claimed=` on `GET /admin/businesses`.** `BusinessStore.list` had filtered
  on both columns since P19 and the query DTO never exposed them, so §40's _Venues_ node had no way
  to ask for the rows it is about — and _All/Pending/Claimed_ could not tell an unclaimed published
  listing from a claimed one, which are the same `status` and entirely different things to a support
  agent.

### 3. The table component takes rendered cells keyed by column, not render functions

`cell: (row) => …` is the prettier API and is a component defined during render — a new identity on
every pass, which `react/no-unstable-nested-components` exists to catch and which this repository's
shared oxlint config enforces. Keying by column rather than by position is what makes the
replacement _better_ than what it replaced: `K` is inferred from the column literals, so a row
missing a cell is a compile error, where the positional version let a column inserted in the middle
silently shift every cell after it.

### 4. The pure half of a `server-only` module lives outside it

The build found this: `components/panel.tsx` imported `readFailureMessage` from
`lib/server/read.ts`, and a `'use client'` component imported `TableScroll` from the same file. The
failure named `session.ts`, six modules down the chain.

So `lib/read-failure.ts`, `lib/profile-fields.ts`, `lib/entitlement-matrix.ts`,
`lib/media-preview.ts`, `lib/notification-catalogue.ts` and `lib/template-variables.ts` now hold the
functions that are pure — no fetch, no cookie, no environment — and the server modules re-export
them. Two things follow: a Client Component may use them, and a plain Vitest process can test them,
which is where this task's new unit coverage lives.

`test/unit/server-boundary.test.ts` now walks the whole import graph from every Client Component and
prints the offending path. It stops at a `'use server'` module, which is the boundary the Server
Action model rests on: what crosses it is a reference to an endpoint, never the module's imports.

### 5. Three screens state a gap rather than inventing a surface

- **Notifications ▸ Inbox** shows the _channel_ — the operator's own `/me/notifications` and the
  triggers that deliver to it — because no route reads another account's inbox and this task did not
  add one. An inbox is personal correspondence; the question a support agent actually has ("why did
  this person not get it?") is answered better by `notification_log`, which records every refusal
  with its reason.
- **Notifications ▸ Email/SMS/Push** show the provider _order_ and say that the credentials are
  environment values. A console able to read them would be a console able to leak them.
- **Locations ▸ Service Areas** is a lookup, not a list, because the API has no platform-wide query
  and should not: the table is indexed on `(owner_type, owner_id)` and a full scan is not a page.

### 6. The entitlement matrix screen says how long a change takes, because it is not instant

`PlanService.setEntitlements` invalidates **nothing** — enumerating a popular plan's subscribers
would be one Redis delete per account inside an admin request — so a subscriber feels a matrix edit
when their cached matrix lapses, bounded by `entitlement.cache_ttl_seconds` (capped at sixty by its
own schema). The first draft of this console claimed the opposite on screen. It now says the truth,
including the asymmetry: a _subscription_ change does take effect at once, because somebody has just
paid for it.

## Consequences

- §40 is 12 of 28 sections built. The remaining sixteen still render their owning task.
- `apps/admin` is 68 routes and ~210 unit tests; the Playwright suite is 34 tests per browser.
- Three acceptance criteria are asserted against **public or subscriber-facing** routes rather than
  against the console's own reads: `/taxonomy/categories`, `/businesses/:idOrSlug` and `/me/can`.
- A defect in P31's `freshAccount` was found and fixed: `unique.slice(0, 6)` is the first six
  characters of a base-36 millisecond clock, which only changes every 1 296 ms, so two accounts
  seeded in one second shared a display name — and the display name is the only handle a fixture has
  on an account whose address is encrypted behind a blind index. The seeders now refuse an ambiguous
  match instead of taking an arbitrary one.
