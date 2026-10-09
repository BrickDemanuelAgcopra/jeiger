# ADR-057 — Occurrences are events materialised from an RRULE in the event's zone; the meeting link is one bundle shown through one decision; saving is a bookmark; calendars outside JEIGER are a hashed-token `.ics` feed and a reconciled Google Calendar push

- **Status:** Accepted
- **Date:** 2026-09-14
- **Task:** P49 · TASK-049
- **Refs:** PRD `EVT-8`, `EVT-9` (and `RSVP-1`, `AUTH-6`, `NOT-2`, `PLAN-2`) · PDD §4 (`event`: "recurrence,
  calendar"), §5.2, §6, §12, §15 · feature map §11 (Recurring; Online/hybrid; Save event, personal calendar,
  .ics, Google Calendar), §29 (`event.online`, `event.hybrid`, `event.recurring`), §32 (saved-event update),
  §37 (`hybrid_events`) · ADR-051 (event core) · ADR-055 (a job carries its instant) · ADR-056 (RSVPs) · PRD
  §12 questions 268–282 · `apps/api/src/modules/event/README.md`

## Context

P43 left four seams: `EVENT_TYPES` said "repeating is P49's recurrence engine", `online_url` was "stored now,
hidden until RSVP by P49" (only the organizer saw it), the _saved_ calendar list answered `pending: 'P49'`, and
`events.saved_event_updated` was a placeholder. Feature map §11 asks for daily/weekly/monthly/custom
recurrence with edit and cancel of one or the series and max repeats; meeting URL, password, instructions,
hide-link-until-RSVP, a provider whitelist and Zoom; saving; `.ics`; Google Calendar. TASK-002 had reserved
three unread Zoom Server-to-Server variables. Nothing in the documents says what an occurrence _is_, what
"RSVP" means for an online link, or how a calendar outside JEIGER is kept current.

## Decision

### 1. An occurrence is an `events` row, materialised to a horizon (q268, q281)

`event_series(rrule, timezone, first_starts_at, max_occurrences, status, materialised_through, …)` holds the
rule; each occurrence is an ordinary event with `series_id`, `occurrence_starts_at` (the instant the rule
produced — stable when the date is moved) and `series_detached`. Occurrences exist up to
`event.recurrence_horizon_days` ahead: `EventSeriesService.materialise` runs after the first publish and nightly
(`event-series` queue, `event.recurrence_materialise_cron`). It holds the series `FOR UPDATE`, skips dates that
exist in any status (a cancelled date is never recreated) or are past, copies fields, themes, hosts and topics,
publishes `event.published` with `seriesId` and `copiedFromEventId`, and marks the series `ended` when the rule
has nothing left. `events_series_occurrence_unique (series_id, occurrence_starts_at)` backs the lock; the
PostgreSQL race test fails with a unique violation when the lock is removed. Everything downstream — RSVPs,
reminders, venue bookings, the index, calendars — sees events, not series. The RSVP module copies settings onto a
new occurrence with its window shifted by the start's distance (`RsvpSeriesSettingsListener`).

### 2. A rule is set on a draft of a kind that repeats (q269, q271)

`PUT /events/:id/recurrence` (`@Requires('event.recurring')`) turns a draft with a start and a zone into occurrence
one. Date and Meetup Events are refused (`NON_RECURRING_EVENT_TYPES`). A `COUNT` above
`event.recurrence_max_occurrences` is refused; a rule with no end stops there; a rule that never repeats or ends
before its start is refused. Editing a draft's start moves the series (`reanchor`); deleting the draft deletes
it. Publishing is the ordinary publish, spending one `events.per_month`. A published series' rule is fixed.

### 3. The engine keeps wall-clock time in the event's IANA zone (q270)

`rrule-temporal` (RFC 5545, Temporal-based) with `temporal-polyfill` expands the rule as `ZonedDateTime` in the
event's zone, so "Saturdays 19:00 Berlin" is 17:00Z before the October change and 18:00Z after; a non-existent
local time moves forward by the gap and an ambiguous one takes the earlier offset. The first start is always
occurrence one (`includeDtstart`), and `COUNT` includes it. Because the library ignores unknown parts and
out-of-range values, `normaliseRrule` checks the part list, `FREQ` (daily or slower), each numeric list's range,
`BYDAY` tokens and `UNTIL`'s UTC form, and canonicalises the order. `recurrence-engine.test.ts` pins Berlin
autumn, New York spring, Sydney's April change, the gap and the fold.

### 4. Edit series / cancel series go through the one write path (q272, q273)

`PATCH /events/:id/series` applies the patch via `EventService.update(…, { fromSeries: true })` to every
occurrence not started and not detached — each with its own checks, audit row and `event.updated`. An ordinary
edit of a published occurrence sets `series_detached`. New dates copy the latest non-detached occurrence
(`copySourceOf`). `startsAt` and `timezone` are refused series-wide. `POST /events/:id/series/cancel` cancels the
series and each upcoming occurrence through `EventService.cancel`; one inside `event.cancel_cutoff_minutes` is
kept and reported.

### 5. One online bundle, one visibility decision (q274, q275)

`online_url`, `online_password`, `online_instructions`, `online_provider`, `online_link_hidden` (default hidden).
`EventOnlineRules`: an in-person event carries none of them; a link is `https`, without credentials, on a host in
`event.online_providers`; instructions and password are bounded; an online or hybrid event publishes only with a
link. `EventOnlineAccess.accessFor(viewer, event)` is the only reader: editors and hosts always see the bundle;
when hidden, Yes/Maybe RSVPs (`EventAttendanceRegistry`) and `Accepted` participants see it and everyone else gets
`rsvp_required` with nulls; when not hidden every viewer who may see the event sees it.
`event.online_link_policy = always_hidden` overrides the organizer. A failing RSVP source hides. The event page,
the `.ics` file, the feed and Google Calendar all ask it; lists never carry the bundle. The mutation that always
reveals fails eight tests.

### 6. Zoom through the organizer's own account (q276)

`POST /events/:id/online/zoom` creates a scheduled meeting (`POST /users/me/meetings`, `type: 2`, local
`start_time` + `timezone`, `duration`) with the organizer's connected Zoom account, stores `join_url` and
`password` through the same whitelist, and keeps `online_meeting_id` with its owner. `ZoomMeetingListener` PATCHes
it on a schedule/details change and DELETEs it on cancellation, logging failures and never throwing. A 401 marks
the connection for reconnection. The route is waived `universal` (an edit) and re-asks the format capability. The
unread `ZOOM_ACCOUNT_ID`/`ZOOM_CLIENT_ID`/`ZOOM_CLIENT_SECRET` are replaced by `ZOOM_OAUTH_CLIENT_SECRET`.

### 7. Saving is a bookmark (q277)

`saved_events(user_id, event_id)`, cascade on the event. `PUT/DELETE /events/:id/save` (waived `universal`)
saves a published event the viewer may see, idempotently. `GET /me/events?list=saved` lists published and
cancelled saved events not yet ended, filtered by visibility; `GET /events/:id` adds `saved` for a signed-in
viewer. `SavedEventChangeListener` sends `events.saved_event_updated` (push, inbox; `cancelled: 'yes' | ''`) to
savers who are neither attending nor organizing, in keyset batches keyed by the envelope.

### 8. `.ics`: one event, and a hashed-token personal feed (q278)

A small RFC 5545 writer (`ics-writer.ts`): TEXT escaping, 75-octet folding that never splits a UTF-8 sequence,
CRLF, UTC `DTSTART`/`DTEND` (no `VTIMEZONE`), stable `UID` (`<eventId>@<web host>`), monotonically increasing
`SEQUENCE`, `STATUS:CANCELLED` for a cancelled event, `URL` only when `http(s)`. `ics-writer.test.ts` parses every
document with `ical.js`, including an injection attempt through a newline. `GET /events/:id/calendar.ics` is public
and answers exactly what the page answers. The feed (`GET /calendar/feed.ics?t=`) is authorised by a 256-bit
token stored only as SHA-256 (`calendar_feed_tokens`, one per person); `POST /me/calendar/feed` issues a new one and
revokes the old, `DELETE` revokes; the URL is built on `calendar.feed_base_url` because calendar applications fetch
the API directly. `t` is already in `SENSITIVE_KEYS`. The feed keeps the default throttle: Google and Apple fetch
every subscription from a few addresses.

### 9. Google Calendar push is reconciliation (q279)

`IntegrationConnections` implements the OAuth 2.0 authorization-code flow with PKCE for Zoom and Google Calendar:
the editable half is `integrations.oauth`, the secret half the environment; a state is 256 bits in Redis for ten
minutes, bound to the account and provider and spent on any attempt; the web callback page posts `code` and
`state` with the same session. Tokens are sealed with the new `CREDENTIAL_VAULT` port (identity; AES-256-GCM,
one AAD per token kind) and refreshed ahead of expiry, keeping a refresh token a refresh did not replace.
`GoogleCalendarSync.syncUser` computes the person's upcoming feed events (their own view of each link) and
reconciles `calendar_sync_items`: insert with the deterministic base32hex id (`googleCalendarEventIdFor`), update on
a changed hash, delete what left or was cancelled, forget without deleting what is over; 409→update, 404→insert,
401→mark and stop, anything else → retry. `CalendarSyncListener` enqueues a sync for connected people an RSVP or an
event change concerns (`calendar-sync` queue, keyed by envelope); `calendar.sync_cron` reconciles every active
connection nightly.

### 10. Working defaults (q280)

`event.recurrence_max_occurrences` 52, `event.recurrence_horizon_days` 90, `event.recurrence_materialise_cron`
`30 2 * * *`, `event.online_providers` Zoom/Google Meet/Microsoft Teams/Webex, `event.online_link_policy`
`organizer_choice`, `event.online_instructions_max_length` 2 000, `calendar.feed_past_days` 30,
`calendar.feed_base_url` `https://api.jeiger.com`, `calendar.feed_max_events` 500, `calendar.sync_upcoming_days`
365, `calendar.sync_cron` `45 3 * * *`, `integrations.oauth` both off.

### 11. Gates and composition (q282)

`PUT …/recurrence` is `@Requires('event.recurring')`; format capabilities stay service-side (ADR-051). Waived
`universal`: `DELETE …/recurrence`, `PATCH …/series`, `POST …/series/cancel`, `POST …/online/zoom`,
`PUT/DELETE …/save`. Waived `self-service`: `IntegrationsController`, `POST/DELETE /me/calendar/feed`. The two
workers and schedules are `EventJobsModule`, imported by `api-worker` only (so `api-core` and `indexer`, which also
import `EventModule`, drain nothing); both queues are in the chart's `api-worker` KEDA list. Erasure and export are
a separate `event-calendar` data-rights contributor: saves, feed token, connections and sync records deleted; a
draft series removed, an active one cancelled; owned meetings forgotten.

## Consequences

- A year of weekly dates is at most a quarter of rows at a time; a cancelled series leaves cancelled rows for the
  dates already created, which is what their attendees need to see.
- Every surface that shows an online link agrees, because there is one decision; a new surface must ask it.
- Calendar subscriptions and Google Calendar copies are only as current as their fetch or the next change; the
  nightly reconciliation bounds drift to a day.
- A leaked feed URL exposes one person's event list until they issue a new one; the token is not guessable and is
  never logged by JEIGER, but an ingress access log that records query strings would hold it — the log pipeline's
  redaction applies to JEIGER's logs only.
- UI (P52, P55, P56) consumes these routes; no UI is part of P49.
