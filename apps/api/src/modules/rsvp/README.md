# `rsvp` module

**PRD areas:** `RSVP-1` · **Opened by:** P04 · TASK-004 · **Basics built by:** P48 · TASK-048
· **Source of truth:** PDD §4, §5.1 `rsvps`; feature map §14 rows 1 and 3 · **Decision record:** ADR-056

RSVPs: Yes / Maybe / cancel, plus-ones, capacity, the RSVP window and deadline, RSVP questions and
basic registration forms, organizer add / remove / guest counts, the attendee list with
entitlement-based detail, attendee insights, and the confirmation, reminder, update and cancellation
notices. Waitlists, tickets and check-in are P86's (`RSVP-2`–`RSVP-4`); dues and fundraising P103's
(`RSVP-5`); the Pro form builder P100's.

## Layout

| Folder / file                            | What it owns                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| `rsvp.controller.ts`                     | `RsvpSettingsController`, `RsvpController`, `AttendeesController` — every route, table below |
| `settings/rsvp-settings.service.ts`      | Opening RSVPs: capacity under `attendees.max`, the window, guests, questions, the form gate  |
| `responding/rsvp.service.ts`             | Yes, Maybe, cancel; organizer add, guests, remove; capacity under the advisory lock          |
| `attendees/attendee-list.service.ts`     | The viewer's detail (`organizer` / `full` / `limited`) and the list                          |
| `attendees/attendee-insights.service.ts` | First-timers, shared interests, age bands and genders under `rsvp.insights_min_cohort`       |
| `reminders/`                             | `RsvpReminders` (schedule, re-check, send) and the `reminder` queue's processor (api-worker) |
| `notifications/`                         | `RsvpNotifier` (four templates) and the `event.updated` / `event.cancelled` consumer         |
| `contributors/rsvp-registrations.ts`     | `DataRightsRegistry`, `ProfileStatRegistry` (`rsvp_count`), `EventAttendanceRegistry`        |
| `rsvp.store.ts`                          | Every read and write of `rsvps` and `event_rsvp_settings`, and `lockEvent`                   |
| `rsvp.events.ts`                         | `rsvp.updated`                                                                               |

## Routes

| Route                                                         | Gate                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /events/:eventId/rsvp-settings`                          | `@Public()`; the event's visibility                                                   |
| `PUT /events/:eventId/rsvp-settings`                          | `@Requires('attendees.max')`, editors; `registration.forms` in the service for a form |
| `GET` / `PUT` / `DELETE /events/:eventId/rsvp`                | the event's visibility; waived `universal`                                            |
| `GET /events/:eventId/attendees`, `…/attendees/insights`      | role, then `attendee_list.full` as a peek                                             |
| `POST /events/:eventId/attendees`, `PATCH`/`DELETE …/:userId` | editors (404 otherwise); waived `universal`                                           |

## Rules this module holds

- **An event takes RSVPs only once an editor opens them**, and only for `RSVP_EVENT_TYPES` (not
  `date`, not `meetup`). `attendees.max` is organizer-audience with no default organizer plan, so
  nothing takes RSVPs until one is granted (PRD §12 q260).
- **Capacity is `SUM(1 + guests)` over Yes rows**, read under `lockEvent`
  (`pg_advisory_xact_lock(hashtextextended(event_id, 0))`) in every write that can move it. Maybe
  takes no place. An event with no capacity of its own is bounded by `rsvp.max_capacity`.
- **The deadline stops a Yes, a Maybe and a change between them — not a cancellation.** Nothing
  changes once the event has started. An organizer ignores the window but not capacity or guests.
- **`removed` is terminal for the attendee**; only an organizer adds them back.
- **Answers are the organizer's.** They appear at `organizer` detail only, never in `rsvp.updated`,
  an audit row or a log line; they are exported to their author.
- **Insights come from public profile answers only** (`PROFILE_ATTRIBUTES`) and every figure is
  withheld below `rsvp.insights_min_cohort`; the viewer is left out of the room.
- **Every rule is a config row** (`rsvp.*`) or a feature key (`attendees.max`,
  `attendee_list.full`, `registration.forms`). No plan or region is named in code.
- **A reminder job carries the start it was scheduled for** and does nothing if the event moved or
  was cancelled; its audience is read when it runs.

## What it depends on

Injected ports and registries only: `EVENT_RSVPS`, `EventAttendanceRegistry` (event);
`PROFILE_NAMES`, `PROFILE_ATTRIBUTES`, `ProfileStatRegistry` (profile); `EntitlementResolver`,
`ConfigStore`, `AuditService`, `NotificationsService`, `QueueService`, `EventBusPublisher`,
`DataRightsRegistry`. It exports nothing, and nothing reads its tables.

## Composition roots

`app.module.ts` (`RsvpModule.forRoot({ processors: false })`) for the routes and the consumer;
`api-worker.module.ts` (`processors: true`) for the `reminder` processor and the erasure
contributor. The `reminder` queue's worker **fails a job name it does not know** — the RPS
countdown reminders need their own handler or queue.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `rsvp.updated` or a registry it contributes to. They never
  import this module's store and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` or a documented waiver in
  `test/requires-sweep.e2e.test.ts`, and emits a domain event.
