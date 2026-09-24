# ADR-103 — A waitlist offer holds the place it is for; attendance is a column, not an RSVP status; and the attendee's QR is ADR-054's bearer credential, rotated on every ask

- **Status:** Accepted
- **Date:** 2026-09-23
- **Task:** P86a · TASK-086a
- **Refs:** PRD `RSVP-2`, `RSVP-3` (and `RSVP-1`, `AUTH-6`, `NOT-2`) · PDD §4 (`rsvp`), §5.1 (`rsvps`),
  §12, §14 · feature map §14 rows 2 and 4, §29 (`waitlist.priority`), §32 (Events), §37
  (`qr_checkin`), §40 (RSVPs & Attendance) · ADR-052 (the advisory lock) · ADR-054 (bearer
  credentials) · ADR-056 (RSVP basics) · ADR-089 §7 (the restaurant's line) · PRD §12 questions
  636–643 · `apps/api/src/modules/rsvp/README.md`

## Context

ADR-056 built `RSVP-1` and deferred the rest of feature map §14 to this prompt by name. What was
left is row 2 — "Event waitlist: auto, capacity trigger, queue position, premium priority,
auto-promotion, claim window, organizer override", with a Super Admin column of "Waitlist toggle,
ordering, subscription weighting, templates" — and row 4 — "QR ticket, unique attendee QR, scanner
(1h before → 24h after), manual check-in, statuses (checked-in / no-show / not coming), bulk
updates, attendance history, retention". `RSVP-4`'s paid tickets are TASK-086b's and `RSVP-5`'s dues
TASK-103's.

The vocabulary was already catalogued and wired to nothing: the `waitlist.priority` feature key with
zero call sites, the `qr_checkin` flag with an empty `gates` list, and the
`events.waitlist_promoted` template seeded off and empty. PRD §12 q262 left "the override past
capacity" here, and q267 left "`rsvp_count` counts standing Yes answers … until P86's check-in
records who went".

The module may not read `events`, `users` or a group's membership; it reaches them through
`EVENT_RSVPS`, `PROFILE_NAMES` and `PROFILE_ATTRIBUTES`.

## Decision

### 1. `RSVP_STATUSES` does not grow (q636)

The queue is its own table and attendance is its own column. Somebody **in a queue has not
RSVPed** — no answers, no place in the count, and they may be queueing while a `not_going` row of
theirs exists. Somebody checked in **did** RSVP, and "said yes and did not turn up" has to stay
sayable. Feature map §14's three "statuses" therefore span the two: _not coming_ is the existing
`rsvps.status = 'not_going'`, which the attendee writes; _checked in_ and _no-show_ are
`rsvps.attendance`, which only an organizer or a scan writes.

This leaves `RSVP_STATUSES`, `RSVP_STATUS_TRANSITIONS`, `COUNTED_RSVP_STATUSES` and the literal
`rsvps_status_check` untouched — the single largest source of ripple in the module.

### 2. An offer holds the place it is for, and expires by being read (q641)

`RsvpStore.headcount` is now **two terms**: every Yes and its guests, plus the party of every
waitlist offer whose `claim_expires_at` is still ahead of the caller's `now`. That is what stops a
passer-by taking the seat the queue has just given away, and it makes claiming need no special
case — `assertCapacity` already leaves the caller's own rows out, so somebody holding an offer finds
exactly the room their held place represents and somebody trying to bring a larger party does not.

A lapsed hold stops counting the instant its deadline passes, whether or not anything has settled
the row (the P81a rule). The delayed job is therefore **bookkeeping**: what it adds is the next
offer and the message to the person who lost the place.

### 3. One promotion pass, inside the lock, announced after commit

`WaitlistPromotion.run` settles lapsed offers and offers whatever is free to the head of the queue.
It is called inside the transaction that already holds `RsvpStore.lockEvent` by every write that can
move the headcount — a cancellation, a removal, a guest-count change, a capacity change, a Yes — and
it **returns** what happened rather than telling anybody, because nothing that needs a connection may
run while a row lock is held (the P60 rule). One consequence worth stating: a Yes runs the pass
first, so on an event with one place free **the queue beats a walk-up**.

### 4. The order is a pure function, and the weighting ships at zero (q638)

`eventWaitlistLine` — an organizer's override first, then the join instant moved earlier by
`rsvp.waitlist_priority_bonus_minutes` for a `waitlist.priority` holder, then the id. Pure, because
the service that decides, the console that draws the queue and the waiting person's own position all
read it. **The bonus defaults to `0`**: feature map §14 calls it "subscription weighting" and states
no number, and a weight is an invented ordering (the P83c rule), so the shipped queue is first come,
first served and the perk changes nothing nobody asked for.

`waitlist.priority` is resolved **at the join** on the joiner's own context and again when they read
their own entry — never in a fan-out over the queue, because that would be a thousand lookups under
a lock.

### 5. One switch, not two (q642)

The platform's is the new `event_waitlist` flag (`gates: []`, seeded off, asked by the service per
the P82b rule); the organizer's is `event_rsvp_settings.waitlist_enabled`. There is no third config
row saying the same thing. "Auto, capacity trigger" is not a third setting either: the queue is a
switch set once and it _engages by itself_ when the last place goes, because joining is refused
(`waitlist_not_full`) while the event still has room.

The flag is asked **at the join only**. Once somebody is in the queue, finishing what was begun for
them is not new work, and an operator switching the feature off must stop new arrivals rather than
strand the people already waiting (P85d's rule).

### 6. The QR is a rotating bearer credential, not a signature (q639)

ADR-054's recipe, as every other bearer credential on the platform uses it — invitations, pay
links, share-date links, calendar feeds, kiosk tokens, waitlist status links and gift codes: 256
bits from the CSPRNG,
base64url, only the SHA-256 stored, looked up **scoped to its event**. `POST …/rsvp/qr` mints and
**replaces**, which is what makes a forwarded screenshot stop working. A signed payload would be
verifiable without a lookup and irrevocable until it expired; nothing is gained by it, because a
check-in is a write and the scanner is online whatever the credential looks like.

### 7. The scanner window, and nobody is a no-show by default (q637, q643)

`checkInWindow` is pure: `rsvp.checkin_opens_before_minutes` (60, from `RSVP-3`) before the start,
until `rsvp.checkin_closes_after_minutes` (1 440, from `RSVP-3`) after the **end**. Measured from
the end rather than the start because a ten-hour festival measured from its start would shut its
scanner fourteen hours after the last guest left.

`rsvps.attendance` is `null` until somebody says. There is **no job** that turns everybody who was
not scanned into a no-show: "nobody ran a scanner" and "they did not turn up" are different facts,
and only one of them is about the attendee. Manual and bulk are one request, because they are the
same decision applied to a different number of people; `status: null` clears a mistake and writes an
`undone` row to the history.

### 8. The history is append-only by the absence of a code path

`event_check_ins` is written once per decision and never edited. PostgreSQL cannot express "insert,
and the retention sweep only", so the guarantee is that no other code path exists (the P58 rule):
`RsvpStore` offers an insert, reads, and exactly **two** deletes — the retention sweep and the
erasure contributor — plus one update that touches `recorded_by` and nothing else.
`rsvp-migration.test.ts` greps the module for any third.

### 9. The organizer's override, and `rsvp_count` (q262, q267)

`POST …/attendees { override: true }` adds somebody past capacity, and `POST …/waitlist/:id/offer`
offers a place past it — an organizer who decides somebody is coming is the authority on that, and
both are audited for exactly that reason. `rsvp_count` keeps its meaning and a second contributor,
`events_attended`, is added beside it: quietly changing what a published number counts is worse than
adding one that says what it means. Neither is displayed until `profile.visible_stats` names it, and
the default does not.

### 10. Working defaults (q640)

Seven new `rsvp.*` config rows. Two are **document numbers** — `checkin_opens_before_minutes` 60 and
`checkin_closes_after_minutes` 1 440, both stated by `RSVP-3`. `waitlist_priority_bonus_minutes`
ships **0** (§4 above) and `attendance_retention_days` ships **unset** — `event.comment_retention_days`'
posture, because a number here deletes the evidence that somebody did or did not turn up.
`waitlist_claim_window_minutes` 1 440, `waitlist_max_entries` 1 000 and
`attendance_retention_cron` `30 4 * * *` are ADR-103 working values.

## Consequences

- **No event takes waitlist entries until an administrator turns the `event_waitlist` flag on**, and
  no scanner works until `qr_checkin` is on. Both ship off, as CLAUDE.md requires of a new
  capability; the staging fixture must enable them for the flows to be exercised.
- **`PUT …/rsvp-settings` is a full replace**, and `waitlistEnabled` defaults to `false` — so a
  client that does not send the field switches a queue off. No client can turn it on before
  TASK-086c, so nothing is lost today, and it is the behaviour every other field on that route
  already has.
- **The `rsvp` queue is new** (`waitlist-claim-expiry`, `attendance-retention`) and claimed by
  `api-worker` in `values.yaml`. Its processor fails a job name it does not know.
- Somebody who buys `waitlist.priority` and never opens the page keeps their old place until they
  do (§4) — recorded as PRD §12 q638.
- Paid tickets, the organizer Money page and every surface are TASK-086b's and TASK-086c's; §40's
  four nav children still name the task.

## References

`packages/contracts/src/event-waitlist.ts`, `event-attendance.ts` ·
`apps/api/src/modules/rsvp/waitlist/`, `attendance/`, `waitlist.controller.ts`,
`admin-waitlists.controller.ts`, `rsvp.processor.ts` ·
`apps/api/src/migrations/1789007100000-CreateEventWaitlistAndCheckIns.ts` ·
`apps/api/src/modules/notification/seed/rsvp-waitlist-copy.ts` ·
`packages/contracts/test/event-waitlist.test.ts`, `event-attendance.test.ts` ·
`apps/api/test/modules/rsvp/` · `apps/api/test/integration/rsvp.integration.test.ts`
