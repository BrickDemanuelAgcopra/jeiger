- [x] TASK-086a · 2026-09-23 · RSVP-2, RSVP-3 · **The event waitlist and QR check-in** — `modules/rsvp`'s
      two remaining halves of feature map §14, which ADR-056 deferred to this prompt by name.

  **`RSVP_STATUSES` did not grow, and that was the first decision.** §14 row 4 lists three "statuses" and row 2
  adds a queue, which reads as five RSVP statuses. It is the wrong reading twice: somebody **in a queue has not
  RSVPed** — no answers, no place in the count, and they may be queueing while a `not_going` row of theirs
  exists — and somebody checked in **did**, so "said yes and did not turn up" has to stay sayable. The queue is
  `event_waitlist_entries` and attendance is `rsvps.attendance`; "not coming" stays the `not_going` the attendee
  already writes. The prize is that `RSVP_STATUSES`, `RSVP_STATUS_TRANSITIONS`, `COUNTED_RSVP_STATUSES` and the
  literal `rsvps_status_check` are all untouched (PRD §12 q636).

  **An offer holds the place it is for.** `RsvpStore.headcount` is now two terms — every Yes and its guests,
  **plus the party of every offer whose `claim_expires_at` is still ahead of the caller's `now`** — which is what
  stops a passer-by taking the seat the queue has just given away, and what makes claiming need no special case:
  `assertCapacity` already leaves the caller's own rows out, so somebody holding an offer finds exactly the room
  it represents and somebody bringing a larger party does not. The hold **expires by being read**, so the delayed
  job is bookkeeping (q641). **A unit test found the bug in that**: `assertCapacity` called `headcount` without a
  `now`, so it judged holds against the wall clock while the promotion pass in the same transaction judged them
  against the request's — and the passer-by got the seat. Every capacity check on the path now takes the same
  instant.

  **One promotion pass**, called inside the lock by every write that can move a headcount (a cancellation, a
  removal, a guest change, a capacity change, a Yes) and **returning** what happened so the timers and the
  messages run after commit (P60). Because a Yes runs it first, **the queue beats a walk-up** on an event with
  one place free — which is the feature, not a side effect. The order is the pure `eventWaitlistLine`
  (property-tested as a total order, stable under equal keys, monotone in the weighting), and
  `rsvp.waitlist_priority_bonus_minutes` ships **0**, so out of the box the queue is first come, first served and
  `waitlist.priority` changes nothing nobody asked for (q638). The entitlement is resolved at the join and on the
  person's own read — never in a fan-out under a lock.

  **One switch, not two**: the new `event_waitlist` flag (seeded off, `gates: []`, asked in the service per P82b)
  and the organizer's `waitlist_enabled`. "Auto, capacity trigger" is a _refusal_ rather than a third setting —
  joining answers `waitlist_not_full` while there is room — so nothing has to happen at the moment an event fills
  (q642). Each flag is asked at the act that **begins** something, so switching a feature off stops new arrivals
  rather than stranding the people already there.

  **The attendee's QR is ADR-054's bearer credential, replaced on every ask** — that, not a signature, is what
  makes a forwarded screenshot stop working, and a check-in is a write so the scanner is online either way
  (q639). It is looked up **scoped to its event**. The scanner window is a pure function measured from the
  event's **end** (q637), and **nothing turns an unscanned attendee into a no-show** (q643): `null` is "nobody has
  said", not a third status. `event_check_ins` is append-only by the absence of a code path — an insert, reads,
  exactly two deletes (retention, erasure) and one update that touches `recorded_by` alone, with a grep test for
  a third. The two new templates are also the **first `events.*` copy whose deep link resolves at all**:
  `EVENT_DEEP_LINK_TEMPLATE` is a path with the id in it, while P48's four still send `{{eventUrl}}`, which
  `DeepLinkTemplateSchema` reads as no link (q541).

  **q262 and q267 resolved**: the organizer's override past capacity is `POST …/attendees { override: true }` and
  `POST …/waitlist/:id/offer`, both audited; `rsvp_count` keeps its meaning and `events_attended` is a second
  contributor beside it, absent from `profile.visible_stats`' default.

  **Two more defects the self-review found, neither caught by a gate.** `offer` and `reorder` never consulted
  `canTransitionEventWaitlist`, so an organizer could offer a place to somebody who had already left the queue —
  the contracts transition table existed and nothing asked it. And **a Maybe takes no place** (q259), so it
  should neither bar joining the queue nor spend a queue entry; both were wrong, in opposite directions.

  **A pre-existing red integration gate, found by running `test:integration` at a task that did not need it.**
  `business-page.integration.test.ts` pinned `NOON = 2026-09-22T12:00:00.000Z` — two days ahead when P82b wrote
  it, as its own comment says, and the past since 2026-09-22T13:00Z. From the next day, case 1b asserted that a
  post scheduled an hour after a **past** noon is still `scheduled`, which P82b's own rule says it is not. Proved
  pre-existing (neither the file nor `BusinessPostService` is touched by this task), fixed by computing `NOON` as
  noon two days from the run, and recorded as q644 with the sweep nobody has run.

  **Gates.** `pnpm format:check` clean; `pnpm turbo run lint typecheck` **23/23**; `pnpm turbo run test`
  **13/13 tasks** in one sequential run:

  ```
  contracts 103 files / 2244 (+2 files: event-waitlist, event-attendance) ·
    api 434 files / 8116 passed, 1 skipped (+4 files: waitlist, attendance, rsvp-migration,
    rsvp-jobs-and-admin) · web 47/476 · admin 23/326 · business 10/271 · ui 16/296 ·
    game 6/49 · config 3/68
  pnpm --filter api test:integration → Test Files 61 passed (61) · Tests 1053 passed | 6 skipped · exit 0
  pnpm --filter api db:migrate → applied CreateEventWaitlistAndCheckIns1789007100000
  pnpm --filter api db:seed   → notification templates, 83 catalogued (81 before)
  ```

  **Three mutation checks.** Zeroing the held-offer term in `headcount` fails exactly the integration test about
  it (1 failure, no others); removing the lapse settle from the pass fails two unit tests; commenting out the
  transition guard fails one — and that last test was _written_ because the guard was missing.

  **Driven against a live `api-core`**, which is the fifth prompt running where that found something no gate
  could — this time in the harness rather than the code. 22 assertions, all passing: joining refused
  `waitlist_not_full` while there is room; the queue opening by itself once full; the freed place **offered and
  held**, so a passer-by gets `409 capacity_reached` (the queue beating a walk-up, proved over HTTP); the holder
  claiming it and the entry ending `claimed` in the row; a re-minted code making the previous one
  `checkin_unknown_token`; the current one checking the attendee in; a real code under another event id a `404`;
  the door list `in=1 noShow=0`; and the scanner answering `checkin_not_open` once the event moved out of its
  window. Every route that can answer "nothing" was probed with its status **and byte length** — none answers
  `200` with an empty body (q632). Two harness facts worth carrying: the refusal code is enveloped at
  `details.reason`, not at the top level, which TASK-086c's clients will switch on; and **`pnpm --filter api
start` dies on `EADDRINUSE` into its own log while the stale process keeps answering `/health/live`** — a
  yesterday-evening `api-core` still owned 3001, so the first walkthrough ran green-ish against a build with none
  of this session's routes and `POST …/check-ins` read as "Cannot POST", which looks exactly like a controller
  that was never registered.

  **Not built, deliberately** — no paid tickets, promo codes or organizer Money (TASK-086b); no surface of any
  kind (TASK-086c), so §40's four nav children still name the task; no job that marks unscanned attendees as
  no-shows (q643); no `events.waitlist_joined` template, because joining answers synchronously with the position
  in it. · Files:
  `packages/contracts/src/{event-waitlist.ts (new),event-attendance.ts (new),rsvp.ts,event.ts,flag-keys.ts,config-keys.ts,notification-templates.ts,domain-events.ts,index.ts}`;
  `packages/contracts/test/{event-waitlist.test.ts (new),event-attendance.test.ts (new),config-keys.test.ts,flag-keys.test.ts,notification-templates.test.ts}`;
  `apps/api/src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.ts (new)`;
  `apps/api/src/modules/rsvp/{waitlist/waitlist.service.ts (new),waitlist/waitlist-promotion.service.ts (new),waitlist/waitlist-timers.service.ts (new),attendance/attendance.service.ts (new),attendance/attendee-token.ts (new),waitlist.controller.ts (new),admin-waitlists.controller.ts (new),rsvp.processor.ts (new),dto/waitlist.dto.ts (new),dto/admin-waitlist.dto.ts (new),entities/rsvp.entity.ts,rsvp.store.ts,rsvp.controller.ts,rsvp.events.ts,rsvp.module.ts,rsvp.types.ts,rsvp-errors.ts,dto/rsvp.dto.ts,responding/rsvp.service.ts,settings/rsvp-settings.service.ts,settings/series-settings.listener.ts,notifications/rsvp-notifier.service.ts,contributors/rsvp-registrations.ts,README.md}`;
  `apps/api/src/modules/notification/seed/{rsvp-waitlist-copy.ts (new),notification-template-defaults.ts}`;
  `apps/api/src/infra/{database/entity-registry.ts,queue/queue.constants.ts}`;
  `apps/api/test/modules/rsvp/{waitlist.test.ts (new),attendance.test.ts (new),rsvp-migration.test.ts (new),rsvp-jobs-and-admin.test.ts (new),rsvp-seams.test.ts,support/rsvp-fakes.ts}`;
  `apps/api/test/{integration/rsvp.integration.test.ts,integration/business-page.integration.test.ts,modules/notification/seed-and-dto.test.ts,requires-sweep.e2e.test.ts,admin-routes.e2e.test.ts,contract/openapi-surface.json,quality/check-catalogues.snapshot.json}`;
  `infra/helm/jeiger/values.yaml`; `docs/adr/ADR-103-event-waitlist-and-check-in.md (new)`;
  `docs/{JEIGER_PRD.md,JEIGER_PDD.md,jeiger-feature-map.md}`; `CLAUDE.md`; both task files.
