# ADR-063 — The community consoles: a read permission split from the decision, six screens over one list, and the two §11 rules that get no nav node

- **Status:** Accepted
- **Date:** 2026-09-16
- **Task:** P55 · TASK-055
- **Refs:** PRD `GRP-1`..`GRP-4`, `EVT-1`..`EVT-9`, `CS-1`..`CS-7`, `CS-9`, `RST-4`, `RSVP-1`, `CFG-2` ·
  feature map §10, §11, §12, §14, §16, §22, §40 · PDD §6, §8.1–§8.5, §21 ·
  ADR-051 (event kinds), ADR-053 (scheme catalogue), ADR-055 (counter-proposal loop),
  ADR-057 (recurrence), ADR-062 (venue request console) · PRD §12 questions 220 (closed), 321–324

## Context

Feature map §40 gives the Super Admin three community sections — **Groups**, **Events** and
**RSVPs & Attendance** — twenty nodes between them. P31 put all twenty in `lib/nav.ts` so the navigation
would not be a lie about the product, and every one of them rendered "planned in TASK-055". This task turns
them into screens.

Four facts decided the shape:

1. **The reads and the decisions were one permission.** Every `/admin/groups` route was gated on
   `permission.community.manage`, which is `mutating: true`, and the Read-only Auditor's grant is _derived_
   as every internal permission that is not. P42 recorded the consequence as **PRD §12 q220** and deferred
   the answer here: the one role whose entire job is reading could not open the console `CS-9` calls an
   admin visualization.
2. **P31's nav permissions for these three sections were placeholders, and wrong.** Groups named
   `permission.group.edit` and Events and RSVPs named `permission.event.edit` — both **group-scoped**
   organizer keys that no internal role holds and that no admin route has ever asked for. Nothing caught it
   for twenty-odd prompts, because a nav permission is only a hint about what to offer.
3. **§40's Events section is mostly one list.** _All_, _Meetup Events_, _Date Events_, _Community/Elite_ and
   _Online/Hybrid/Recurring_ differ by a kind, a pair of kinds, a format or a series test.
4. **§11's and §14's Super Admin columns ask for rules, not for rows.** "Enable each type, entitlement per
   type", "Character limits, editor rules, … max topics", the RSVP guest and cohort limits — every one is a
   `config` row, a feature flag or an entitlement, each with its own console and its own audit trail.

## Decision

### 1. `permission.community.read` — a new non-mutating catalogue entry, which is what q220 predicted

Every **read** route on the five APIs these consoles use asks `permission.community.read`; every **decision**
keeps `permission.community.manage`. The new key is `mutating: false` and `internal`-scoped, so the Read-only
Auditor holds it **by derivation** and gains no power to approve, close or transfer anything. The Community
Manager holds both explicitly — a role that could decide and not read would have a console full of buttons
over an empty table.

This is the same read/write split the catalogue already makes eight times (`config`, `flag`, `role`,
`location`, `taxonomy`, `catalog`, `feed`, `plan`). It covers five modules' consoles with one key rather than
five, because they are one console's worth of subject — a group, its events, their cost shares, the venue
bookings those produce and the RSVPs against them — read by the same people for the same reasons.

`lib/nav.ts`'s three placeholder permissions are replaced with it, and `test/unit/community.test.ts` asserts
that none of the three is ever a group-scoped key again.

**The catalogue is upserted by `db:seed`, not at boot.** Adding a permission therefore needs the seed to run
before the guard will grant it — which is exactly how a deploy works, and is the reason the first browser run
of this task's suite failed with every panel refused.

### 2. Read-only everywhere except where a document already named a decision

The only writes are the four that existed before this task: a group's approval decision, its status, its
transfer (P42) and a cost-sharing scheme row (P45). The Events, Cost-Share Proposals, Venue Bookings and RSVPs
screens have **no** writes, and each says why on the screen:

- **an event** — PDD names no administrative transition on `events`; "cancel this event from the console"
  would be a state change no state machine knows about;
- **a negotiation round** — PDD §8.2 gives approve and reject to the organizer, and a decision made here
  would be a transition whose actor the audit trail could not honestly name;
- **a venue booking** — PDD §8.5 gives the answer to the venue under `permission.reservation.manage` at that
  business, and the capacity ledger that makes an acceptance safe is held under _that venue's_ advisory lock
  (ADR-062 §3). An administrator answering on a restaurant's behalf would be a commitment it never made;
- **an RSVP** — it is a person's own answer about their own attendance, and §14 gives no Super Admin column a
  verb over one.

### 3. Six §40 screens over one route, one query builder and one preset table

`GET /admin/events` takes every filter as a column of `events` (`EventStore.adminList`), and the screens are
query strings: `EVENT_SCREENS` in `lib/server/community.ts` is the whole of "what does _Community/Elite_
show", read by both the page and its test. **Recurring is a null test on `series_id`**, not a kind — ADR-057
materialises each occurrence as an ordinary `events` row, so there is nothing else it could be.

A list carries **both state columns**: `status` is publication and `state` is PDD §8.1's negotiation machine.
They routinely disagree — a published Date Event whose invitee never answered is `published` and `Sent` — and
a table showing one would hide exactly the rows an operator opens this console to find.

A list carries **no online bundle, no description and no participant identifiers**. P49's rule is that the
meeting link, password and instructions have one decision service (`EventOnlineAccess`) and that lists never
carry what it decides; being an administrator does not make a list of every online event the right place for
a column of meeting passwords. The contracts schema is `.strict()`, so this is enforced rather than intended.

### 4. The two screens §40 has no node for go on pages it already has

The §40 catalogue is compared against the document line for line by `nav.test.ts`, which is the only thing
keeping a twenty-eight-section tree honest. So neither homeless screen gets an invented child:

- **event-type rules, flags and the editor limits** are two panels on the `/events` **section landing**,
  which is a real destination the sidebar already links. The value they add is the _pairing_ — a kind is
  creatable when its capability is entitled **and** its flag is on, and nothing else shows both halves
  because nothing else knows they answer one question. The flag is resolved **globally**, and the screen says
  so: targeting is per request, so "is `date_events` on" has one answer per audience and the only one a
  console can state is whether the switch is thrown at all.
- **the scheme catalogue editor** sits above the negotiations on `/events/cost-share-proposals`, which puts
  the acceptance criterion's cause and its effect on one page.

### 5. Three §40 nodes are filters or rules rather than new consoles

- **Groups ▸ Group Reviews** is `/admin/reviews?entityType=group` — the same queue, the same
  `permission.review.moderate` and the same decision, with one filter added to the API. Two queues would be
  two places for a decision to be recorded and one of them would starve.
- **Groups ▸ Roles** is §10's _matrix_, read from the RBAC catalogue that `apps/api` upserts on every deploy.
  §10 gives "Assign" to the organizers at their own scope; who holds what _at one group_ is on that group's
  page, and the recovery path when nobody does is the force transfer there.
- **Groups ▸ Discussions** is §10's "Enable, sorting, moderation queue, notifications" — the
  `group.discussion_*` config rows, plus a panel saying where a reported post goes. **There is deliberately
  no platform-wide list of posts**: a private group may hide its discussions, `groupVisibilityFor` is the one
  implementation of that rule, and a console listing every group's posts would have to bypass it — publishing
  to sixteen internal roles exactly what §10 lets organizers withhold.

### 6. Six children name the task that builds the feature, rather than showing an empty table

Events ▸ Paid and the four RSVPs & Attendance screens beyond RSVPs are `RSVP-2`..`RSVP-4` (**TASK-086**);
Events ▸ Templates is `EVT-10` (**TASK-087**). An empty tickets table reads as "nobody has ever sold a
ticket", which is the one thing a console must not say by accident — the same call P32 made for Content ▸ Q&A.

## Consequences

- **A repeated query parameter with one value now validates.** `@IsArray()` alone refuses `?status=pending`,
  because a repeated parameter arrives as a string when there is one of it. P42's `GroupListQueryDto` had
  carried that latent since it was written; the controller tests had only ever passed arrays. The
  `@Transform` that wraps a scalar — already used by `search.dto.ts` — is now on every array query field
  these consoles send.
- **`VenueBookingStore`'s filter takes an optional `businessId`**, so the venue's console and the
  platform-wide one are one query builder. Two would be two places for ADR-062's overlap predicate to drift.
- **`EVENT_NEGOTIATION` gains `listNegotiations`**, a narrow list row rather than a snapshot: the owner
  filters and pages its own table and cost-share decorates the page with the scheme and the rounds from its
  own, one batch each. A snapshot per row would be twenty-five extra reads for four numbers.
- **`EventResponsesService.adminView`** is `view` with the organizer check removed and _nothing else_
  changed — same rounds, same order, same omissions. An administrator reading a disputed negotiation and the
  organizer living through it read the same object; two presenters would be two chances for one to be wrong.
- **`CS-9` is half-shipped on purpose.** The rows an acceptance or counter-proposal rate is computed from are
  here; the charts are TASK-089's, which owns the read model. A rollup computed here would be a second one.
- **Rounds used is the highest round any one participant reached**, not the row count: PDD §8.2 bounds the
  loop per participant, and counting rows would tell an operator a negotiation was closer to its ceiling than
  it is.
- **The strict contracts schemas make a malformed row fail the whole panel.** The first run of the browser
  suite proved it: a seeded `policy_findings` entry of an invented shape made `/groups/all` read as
  unavailable rather than render a bad row. That is the posture P51 asked for, and the fixture was wrong.

## References

- `packages/contracts/src/rbac.ts` (`permission.community.read`), `src/admin-community.ts`
- `apps/api/src/modules/event/admin-events.controller.ts`, `event.store.ts` (`adminList`, `negotiationPage`)
- `apps/api/src/modules/costshare/admin-proposals.controller.ts`, `responses/event-responses.service.ts`
- `apps/api/src/modules/restaurant/admin-venue-bookings.controller.ts`, `apps/api/src/modules/rsvp/admin-rsvps.controller.ts`
- `apps/api/src/modules/group/admin-groups.controller.ts` (read/manage split, `:groupId/roles`)
- `apps/admin/src/lib/nav.ts`, `src/lib/server/community.ts`, `src/actions/community.actions.ts`
- `apps/admin/e2e/community.spec.ts` — the acceptance criteria, executed
- PRD §12 q220 (closed here), q321–q324
