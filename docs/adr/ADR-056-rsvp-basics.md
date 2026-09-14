# ADR-056 — RSVPs are the rsvp module's own rows, opened by an organizer under `attendees.max`; capacity is a sum under an advisory lock; the attendee list's detail is decided once and insights are k-anonymous aggregates of public answers

- **Status:** Accepted
- **Date:** 2026-09-14
- **Task:** P48 · TASK-048
- **Refs:** PRD `RSVP-1` (and `EVT-2`, `AUTH-6`, `NOT-2`) · PDD §4 (`rsvp`), §5.1 (`rsvps`), §6, §12,
  §14 · feature map §2 (RSVP count), §14 rows 1 and 3, §29 (`attendees_max`, full attendee list,
  registration forms), §32 (Events) · ADR-051 (event core) · ADR-052 (venue bookings, the advisory
  lock) · ADR-055 (a job carries its instant) · PRD §12 questions 258–267 ·
  `apps/api/src/modules/rsvp/README.md`

## Context

`modules/rsvp` was an empty scaffold. PRD `RSVP-1` asks for "RSVP Yes/Maybe/cancel, plus-ones,
capacity, opening date, deadline, RSVP questions, registration forms", feature map §14 adds the
organizer's "set limits, add/remove attendees, edit guest count", the attendee list "full for
premium, limited for free" with "first-timers, shared interests, age/gender insights" under
"privacy/aggregation rules", and §32 the RSVP confirmation and reminder. PDD §5.1 names a `rsvps`
table and nothing else. Earlier prompts left seams: `attendees.max` (an organizer-audience limit
"P48 applies"), the calendar's _attending_ list, the `rsvp_count` profile statistic, four placeholder
templates, and a `reminder` queue with no worker.

The module may not read `events`, `event_hosts`, a group's members or a profile's answers.

## Decision

### 1. Which events take RSVPs (q258)

Every kind except `date` and `meetup` (`RSVP_EVENT_TYPES`): those two are attended through
`event_participants` and a negotiated cost share. The event module answers through a new read port,
`EVENT_RSVPS` — facts (kind, status, group, start, title, cancel reason), `visibleTo(viewer)` (exactly
`EventAccess.canView`) and `roleOf(user)` (`editor` / `host` / `none`) — the `EVENT_BOOKINGS` shape.

### 2. An organizer opens RSVPs, and `attendees.max` bounds the capacity (q260, q263)

`PUT /events/:eventId/rsvp-settings` writes one `event_rsvp_settings` row: capacity (people, guests
included), `opens_at`, `closes_at` (the deadline; default the start, never after it), `max_guests`
and the questions. The route is `@Requires('attendees.max')` and reads the resolved limit with
`@Entitlement()` — the `groups.max` shape — so capacity ≤ limit, `null` capacity only under an
unmetered grant, and always ≤ `rsvp.max_capacity`. Lowering capacity below the current headcount is
a 409. An event with no row takes no RSVPs. One optional free-text question is the basic RSVP
question; more is a registration form and the service asks `registration.forms` as a peek.

### 3. Responding: one row per person, capacity under a lock (q259, q261)

`PUT /events/:eventId/rsvp` (Yes or Maybe, guests, answers) and `DELETE` (cancel) create or update
the person's single `rsvps` row. Checks, in order: visible (404), a kind that takes RSVPs, settings
exist and the event is published and not started, the window, guests within both limits, answers
(required, length, choices), the status move (`RSVP_STATUS_TRANSITIONS`), then capacity. Capacity
is `SUM(1 + guests)` over Yes rows — Maybe takes no place — and a sum across rows is held by
`pg_advisory_xact_lock(hashtextextended(event_id, 0))` taken before the count in every
headcount-changing write (ADR-052's pattern). Cancelling ignores the deadline. The routes carry no
`@Requires()` and are waived `universal`: saying Yes is not a tier of anything.

### 4. The organizer manages the list (q262)

`POST /events/:eventId/attendees` (add as Yes), `PATCH …/:userId` (guests) and `DELETE …/:userId`
(remove) are for editors only (404 otherwise), ignore the window, and are held to capacity and the
guest limits; the override is P86's. `removed` is terminal for the attendee. Each writes an
`admin_audit` row with the attendee, status and guests — never the answers. Waived `universal`,
like `EventParticipantsController`.

### 5. The attendee list's detail is decided once

`AttendeeListService.detailFor`: an editor or host sees `organizer` detail (every row, answers
included); anyone else who may see the event is asked `attendee_list.full` as a peek — allowed is
`full` (every Yes and Maybe, name and guests), refused is `limited` (counts, the first
`rsvp.limited_attendee_preview` names, and the refusal's `upgradePath`). No plan is named anywhere.

### 6. Insights are k-anonymous aggregates of public answers (q264)

`GET /events/:eventId/attendees/insights` serves the same audience as the full list. A new profile
port, `PROFILE_ATTRIBUTES`, answers age in years, gender and interests **only from answers whose
visibility is `public`** (filtered in SQL), plus the viewer's own interests. The viewer is left out
of the room. `aggregateCounts` (contracts, pure) withholds a distribution fewer than
`rsvp.insights_min_cohort` people answered and sums smaller rows into `suppressed`; single numbers
(first-timers, people sharing an interest) are `null` below k. Ages come in five bands and never
under 18. A first-timer is a Yes whose `first_going_at` has no earlier Yes in the same group (or
anywhere, standalone), which is why `rsvps.group_id` is a snapshot of the event's group.

### 7. What the module tells people, and who else learns of an RSVP (q265, q267)

After commit: `rsvp.updated` (ids, status, guests), `events.rsvp_confirmed` on a new Yes or Maybe,
and one reminder job per `rsvp.reminder_offsets_minutes` offset on the `reminder` queue, keyed on
the event and **the start instant**; the worker re-reads the event and does nothing if it moved or
was cancelled (ADR-055's rule), and reads the audience when it runs. `RsvpEventChangeListener`
sends `events.updated` (details or schedule) and `events.cancelled` to Yes and Maybe, keyed on the
envelope id. Saved-event updates are P49's. Three registrations: `DataRightsRegistry` (delete the
person's RSVPs, forget them as `added_by`/`removed_by`/`updated_by`), `ProfileStatRegistry`
(`rsvp_count`, standing Yes answers) and a new `EventAttendanceRegistry` in the event module, through
which the calendar's _attending_ and _past_ lists include RSVPed events — a registry rather than an
injected port so `IndexerModule` needs no RSVP module.

### 8. Working defaults (q266)

Nine `rsvp.*` config keys, each an ADR-056 working value: `max_capacity` 10 000,
`max_guests_per_rsvp` 5, `max_questions` 10, `question_max_length` 300, `answer_max_length` 1 000,
`limited_attendee_preview` 5, `insights_min_cohort` 5, `reminder_offsets_minutes` [1440, 60],
`remind_maybe` false.

## Consequences

- No event takes RSVPs until an organizer plan grants `attendees.max` (q260). The staging fixture
  must grant it for RSVP flows to be exercised.
- The `reminder` queue now has a worker that fails any job name it does not know, so the RPS
  countdown reminders (`RPS-4`) must add a handler there or use its own queue rather than be silently completed.
- Four templates ship with copy and are filled into existing databases by the migration.
- Waitlist, tickets, check-in and the organizer override past capacity are P86's; the Pro form
  builder is P100's; saved-event updates P49's; the web and admin consoles P52 and P55.

## References

`packages/contracts/src/rsvp.ts` · `apps/api/src/modules/rsvp/` ·
`apps/api/src/modules/event/rsvps/event-rsvps.port.ts` ·
`apps/api/src/modules/event/calendar/event-attendance.registry.ts` ·
`apps/api/src/modules/profile/directory/profile-attributes.port.ts` ·
`apps/api/src/migrations/1789003000000-CreateRsvpTables.ts` ·
`apps/api/test/modules/rsvp/` · `apps/api/test/integration/rsvp.integration.test.ts`
