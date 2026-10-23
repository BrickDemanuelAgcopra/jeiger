- [x] TASK-048 · 2026-09-14 · PRD RSVP-1 (EVT-2, AUTH-6, NOT-2) · Feature map §2 (RSVP count), §14 rows 1 and 3, §29, §32 · PDD §4 `rsvp`, §5.1 `rsvps`, §6, §12, §14 · ADR-056 · PRD §12 q258–267 (new) · **RSVP basics: Yes/Maybe/cancel, plus-ones, capacity, window and deadline, questions and basic forms, organizer add/remove/guest counts, the entitlement-based attendee list, k-anonymous insights, and the confirmation, reminder, update and cancellation notices.**

  **Prompt:** P48 · **Commits:** `git log --grep 'RSVP-1'` (contracts, event/profile ports, rsvp module, tests, docs).

  **What was built**
  - **Contracts:** `src/rsvp.ts` — `RSVP_STATUSES` (going, maybe, not_going, removed) with `RSVP_STATUS_TRANSITIONS` per actor, `RSVP_EVENT_TYPES` (every kind but `date` and `meetup`), question types and `isRegistrationForm`, strict `RsvpSettingsWriteSchema`/`RsvpWriteSchema`, list and insight views, `aggregateCounts` and `ageBandOf`, `RSVP_ERROR_CODES`. Nine `rsvp.*` config keys; the `rsvp.updated` domain event; `events.rsvp_confirmed`, `events.reminder`, `events.updated` and `events.cancelled` implemented, with copy in `notification/seed/rsvp-copy.ts`.
  - **Migration** `1789003000000-CreateRsvpTables`: `event_rsvp_settings` (window CHECK, capacity ≥ 1, `max_guests` ≥ 0, questions an array) and `rsvps` (status from the catalogue, unique `(event_id, user_id)`, guests only on Yes/Maybe, indexes for the headcount, the person and erasure); fills the four templates; reversible.
  - **Event module:** `EVENT_RSVPS` port (facts, `visibleTo` = `EventAccess.canView`, `roleOf`); `EventAttendanceRegistry`, through which the calendar's attending and past lists include RSVPed events (`e.id = ANY($5)`).
  - **Profile module:** `PROFILE_ATTRIBUTES` — age, gender and interests from **public** answers only (filtered in SQL), plus the viewer's own interests.
  - **`modules/rsvp`:** `GET/PUT /events/:eventId/rsvp-settings` (`@Requires('attendees.max')`, the limit bounds capacity; `registration.forms` peeked for a form; capacity below headcount is a 409); `GET/PUT/DELETE /events/:eventId/rsvp`; `GET /events/:eventId/attendees` (organizer or host → everything; `attendee_list.full` → every name; otherwise counts, `rsvp.limited_attendee_preview` names and `upgradePath`) and `…/insights` (same audience, `rsvp.insights_min_cohort`); `POST/PATCH/DELETE …/attendees[/:userId]` for editors. Capacity is `SUM(1 + guests)` over Yes rows under `pg_advisory_xact_lock`. Organizer changes write audit rows (never answers). `rsvp.updated` after commit. Reminders on the `reminder` queue keyed on the start instant and re-checked by `RsvpReminderProcessor` (api-worker; an unknown job name fails). `RsvpEventChangeListener` sends update and cancellation notices. Contributors: data rights (erase and export), `rsvp_count`, calendar attendance. The attendee's and organizer's mutating routes are waived `universal` in the sweep.

  **Acceptance evidence**
  - **Capacity enforcement** — `test/modules/rsvp/rsvp.service.test.ts` "capacity enforcement" (9 tests: guests counted, Maybe free, organizer held to capacity, `rsvp.max_capacity` fallback, capacity below headcount refused, a crowd fills to exactly 10). Integration: two concurrent last-place Yes answers → `['capacity_reached', 'ok']`. **Mutation:** capacity check removed → 4 unit tests failed; advisory lock removed → the integration race failed (`['ok', 'ok']`); restored → all pass.
  - **Deadline** — "deadline and window" (6 tests: before opening, up to and at the deadline, cancel after the deadline, a started event, organizer after the deadline). **Mutation:** window check removed → 2 failed.
  - **Plus-one limit** — "plus-one limit" (5 tests: settings maximum, Maybe, platform ceiling, settings above the ceiling, organizer edit). **Mutation:** guest check removed → 3 failed.
  - **Free user sees limited attendee list** — `test/modules/rsvp/attendee-list.test.ts` (limited preview with `upgradePath`, asked as a peek; full list without answers; organizer and host with answers; 404). **Mutation:** detail forced to `full` → 2 failed.

  **Verification (executed)**

  ```
  $ pnpm -r outdated                  only the React Native / Expo group (pinned by the Expo SDK); nothing applied
  $ pnpm lint                         Tasks: 10 successful, 10 total
  $ pnpm typecheck                    Tasks: 13 successful, 13 total
  $ pnpm test                         Tasks: 13 successful, 13 total
      contracts 52 files / 1140 passed · api 293 files passed (5767 passed, 1 skipped)
      config 67 · ui 278 · web 204 · admin 210 · business 148
  $ vitest run --project unit test/modules/rsvp        3 files, 72 passed
  $ vitest run test/requires-sweep.e2e.test.ts test/admin-routes.e2e.test.ts test/composition-roots.test.ts   24 passed
  $ UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract   16 passed (+ rsvp-settings, rsvp and attendees routes)
  $ vitest (temporary PostGIS-only config) test/integration/{rsvp,event,migrations,invitation,proposal-rounds,cost-share,venue-booking}.integration.test.ts
      Test Files 7 passed · Tests 69 passed (rsvp 7, event +1 calendar test)
  $ pnpm audit --audit-level high     4 moderate, no high/critical
  ```

  The first full `pnpm test` failed one test — `coverage-exclusions` "excludes a module folder only while it is empty" — because `src/modules/rsvp/**` was still excluded from coverage; the line was removed, `rsvp` added to the measured list, and the rerun above passed (the api count is that run's 293 files; 5767 is the first run's 5766 passes plus the fixed test).

  **Integration caveat.** As in TASK-043–047, the full `test:integration` harness was **not** run; the seven PostgreSQL files ran through a temporary Vitest config starting only the pinned PostGIS image, deleted afterwards. The Redis/Cassandra-dependent files, the full project and `test:cov` were not run. No UI work (P52/P55).

  **Files touched**
  - **New — contracts:** `src/rsvp.ts`, `test/rsvp.test.ts`. **Amended:** `src/index.ts`, `src/config-keys.ts`, `src/domain-events.ts`, `src/notification-templates.ts`, `test/notification-templates.test.ts`.
  - **New — api:** migration `1789003000000-CreateRsvpTables.ts`; `modules/rsvp/{rsvp.module,rsvp.controller,rsvp.store,rsvp.events,rsvp-errors,rsvp.types}.ts`, `entities/rsvp.entity.ts`, `dto/rsvp.dto.ts`, `settings/rsvp-settings.service.ts`, `responding/rsvp.service.ts`, `attendees/{attendee-list,attendee-insights}.service.ts`, `reminders/{rsvp-reminders.service,rsvp-reminder.processor}.ts`, `notifications/{rsvp-notifier.service,event-change.listener}.ts`, `contributors/rsvp-registrations.ts`; `modules/event/rsvps/event-rsvps.{port,provider}.ts`, `modules/event/calendar/event-attendance.registry.ts`; `modules/profile/directory/profile-attributes.{port,service}.ts`; `modules/notification/seed/rsvp-copy.ts`.
  - **Amended — api:** `app.module.ts`, `api-worker.module.ts`, `infra/database/entity-registry.ts`, `modules/event/{event.module,event.store}.ts`, `calendar/event-calendar.service.ts`, `modules/profile/profile.module.ts`, `modules/notification/seed/notification-template-defaults.ts`, `vitest.config.ts` (rsvp now measured), READMEs (rsvp, event, profile).
  - **Tests — api:** new `test/modules/rsvp/{support/rsvp-fakes.ts,rsvp.service.test.ts,attendee-list.test.ts,rsvp-seams.test.ts}`, `test/integration/rsvp.integration.test.ts`; amended `test/modules/event/event-seams.test.ts`, `test/modules/notification/seed-and-dto.test.ts`, `test/integration/event.integration.test.ts`, `test/requires-sweep.e2e.test.ts`, `test/coverage-exclusions.test.ts`, `test/contract/openapi-surface.json`.
  - **Docs:** `docs/adr/ADR-056-rsvp-basics.md`, `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q258–267, `docs/JEIGER_PDD.md` §5.2 note, `CLAUDE.md` (registry and aggregation pattern), `Pending_Tasks.md`.
  - **Dependencies:** none added or changed.

  **Known and accepted**
  - Date and Meetup Events take no RSVPs (q258); a Maybe takes no place (q259). No event takes RSVPs until an organizer plan grants `attendees.max`, and the staging fixture does not grant it yet (q260).
  - Cancelling ignores the deadline (q261); an organizer is held to capacity, the override is P86's (q262); one optional free-text question is free, more is `registration.forms` (q263).
  - Insights go to the full-list audience with k = 5 (q264). Saved-event updates are P49's (q265). Working defaults (q266). `rsvp_count` counts standing Yes answers (q267).
