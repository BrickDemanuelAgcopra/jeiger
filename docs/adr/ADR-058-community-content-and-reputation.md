# ADR-058 — Event comments and group discussions are owned by the modules they hang off, report to Trust & Safety and keep an organizer queue; the event chat is a joined `event` conversation; attendees add to an event's album and review it behind `event_reviews`; group statistics and organizer reputation are read models fed by a signal registry that aborts on a failing source, scored by pure functions, with a revocation the nightly run cannot undo

- **Status:** Accepted
- **Date:** 2026-09-14
- **Task:** P50 · TASK-050
- **Refs:** PRD `EVT-9` (photos, reviews, comments, chat), `SOC-4` (event comments/chat, group discussions), `GRP-4`
  (discussions, statistics, reputation, Super Organizer) · PDD §4 (`group`: "discussions, … reputation"), §5.1, §12 ·
  feature map §10 (Group statistics; Group discussions; Group quality / organizer reputation), §11 (Event photos,
  reviews, comments, chat), §16 (Super Organizer), §17, §19 (Event comments … & event chat), §31 (report comment,
  discussion; remove content), §32 (Reviews & content: comment, like, discussion), §37 (`event_reviews`) · ADR-024
  (media), ADR-029 (reviews), ADR-031 (messaging), ADR-032 (trust), ADR-050 (groups), ADR-051 (events), ADR-056
  (RSVPs), ADR-057 · PRD §12 questions 283–298 · `apps/api/src/modules/{event,group}/README.md`

## Context

P42, P43 and P24 each left a seam for P50: the group README said "Discussions, group statistics and organizer
reputation (`GRP-4`) are P50"; `CONVERSATION_KINDS` carried `event` as "P50's event chat. Catalogued, not
creatable"; the event README listed "Photos, reviews and chat (P50)". `CASE_ENTITY_TYPES` already had `comment`
and `discussion`, `rbac.ts` already had `permission.discussion.moderate` and `permission.group.analytics`,
`badges.ts` had `super_organizer` as `awardedBy: 'earned'` with no rule engine, and three
`reviews_content.*` templates were placeholders. The documents name every capability and the Super Admin's
controls ("Enable, threading, reactions, retention", "Scoring algorithm, thresholds, badge criteria, revocation")
and no number, no formula and no membership rule.

## Decision

### 1. Owned where they hang off; no feature key; "Enable" is config (q283)

Comments live in `modules/event/comments`, discussions in `modules/group/discussions` (the social README had
already said so). Neither is something feature map §29 sells, so the participant routes are waived `universal`;
organizer actions are `EventAccess.loadEditable` (as editing an event is) or `@RequiresPermission(…,
{ scopeParam: 'groupId' })`. `event.comments_enabled`, `event.chat_enabled` and `group.discussions_enabled` are
config postures; the only flag is `event_reviews`, which §37 names.

### 2. Tombstones and threads (q284, q290)

`COMMUNITY_POST_STATUSES` is `published | deleted | removed`, shared by both modules. An author's delete keeps a
bodiless row while replies hang off it and removes it otherwise; a moderator's removal is always a tombstone with
a reason. The database holds "`published` ⇔ text" and "`removed` ⇔ reason". Comment depth is
`event.comment_thread_max_depth` (0 = no replies), with `root_id` for a thread and `ON DELETE CASCADE` on
`parent_id`; a discussion reply answers the post or a top-level reply. Counts are **recomputed** in the write's
transaction, never incremented (the review aggregate's rule). Blocked authors are hidden both ways.

### 3. Reports: trust first, then the local queue (q285)

A new trust port, `TRUST_REPORTS`, calls `ReportService.file` on the reporter's behalf, so the reason catalogue,
self-report refusal and `trust.report_rate_per_day` apply. The owning module then records its own report row with
the case id — the organizer's queue (`GET /events/:id/comments/reports`, `GET /groups/:id/discussion-reports`),
because trust's cases are internal. One open report per person per post (a unique index; `NULLS NOT DISTINCT` for
an opening post). Deciding locally resolves the local rows; removing resolves every open one on the post.

### 4. Event reviews: one eligibility decision behind `event_reviews` (q286)

`ContentSubjectContributor` gains an optional `mayReview`; `ReviewService.write` asks it after visibility and
ownership (a first review and an edit alike), and the registry fails closed. The event's answer is
`EventReviewEligibility.composerFor`, which the event page also returns as `reviewComposer`. Flag off →
`{ shown: false, reason: 'disabled' }`. Attendance is `EventAttendees`, extracted from P49's
`EventOnlineAccess.hasRsvped` so the link, the album, reviews and the chat share one definition of "attending".

### 5. The album: contributors beside managers (q287)

`MediaOwnerContributor` gains an optional `canContribute`. Upload asks `canContribute` (manage ∨ contribute);
update and delete allow the uploader who may still contribute; reorder stays manager-only. The event answers
attendees and hosts of a published or cancelled event. The event page carries `album: { photoCount,
canContribute }`.

### 6. Retention per event, from its end, with no default (q288)

`event-content-retention` (in `EventJobsModule`, `api-worker` only) deletes the comments and the chat of events
that ended at least `event.comment_retention_days` / `event.chat_retention_days` ago. Both keys are undefaulted —
the `messaging.retention_days` argument — so nothing is deleted until an administrator decides. `event_chats`
records which events have a chat, so the sweep never asks social about every ended event.

### 7. The chat is a joined `event` conversation (q289)

Social exports `EVENT_CHATS` (join, remove, delete) — the `BUSINESS_THREADS` split: social stores the thread,
the event module decides who belongs. `POST /events/:id/chat` checks visibility, `event.chat_enabled`, a published
event and attendance, then joins; the first join opens it (`conversations_subject_key` makes a race one thread).
Everyone is a `member`, so the owner-only "add participants" route cannot bypass attendance.
`RsvpChatListener` removes somebody whose RSVP became `not_going`/`removed` unless they still attend.

### 8. Locks (q291)

A locked discussion refuses replies and likes from members; moderators may still write. Lock names who locked it;
erasing that moderator forgets the id and keeps the lock.

### 9. Following and notifications (q293)

Starting or replying follows. `reviews_content.discussion` → followers except the replier, keyed per reply;
`reviews_content.comment` → the organizer (a comment) or the parent's author (a reply); `reviews_content.like` →
the author once per liker. All fired after commit and never fail the write. The three templates are implemented
(`community-copy.ts`, filled by the P50 migration).

### 10. Organizer reputation: pure, configurable, recognitions public (q294, q295)

`scoreOrganizer` and `decideRecognition` live in `@jeiger/contracts/organizer-reputation.ts`: four components in
[0, 1] (rating, activity, reliability, community), an unanswerable one left out, `round(100 · Σwc / Σw)`. Super
Organizer at `minScore` with `minEventsHeld` and `minReviews`, kept until below `revokeBelowScore` (hysteresis);
Featured at its own `minScore`, optionally requiring Super Organizer. The inputs come from `GroupSignalRegistry`:
the event module (held and cancelled events in the window, displayed event ratings), the group module (groups the
account is Primary Organizer of, their members and displayed ratings) and, for statistics, the RSVP module. The
badge is set through profile's new `EARNED_BADGES`. Recognitions are public (`GET /organizers/:id/recognition`,
`/organizers/featured`); the score is the Super Admin's.

### 11. A signal source that throws aborts; statistics refresh on read (q296)

Unlike `EventAttendanceRegistry` (which leaves a failing contributor out), `GroupSignalRegistry` **rejects**: an
organizer scored with the events source missing is an organizer with no events, and a Super Organizer badge
revoked on an outage. The nightly pass logs the organizer and keeps yesterday's row. Group statistics
(`GET /groups/:id/statistics`, `permission.group.analytics`) are rebuilt nightly and on read when older than
`group.statistics_max_age_minutes`; a failed refresh serves the stored row, or 503 when there is none.

### 12. Revocation and the badge (q298)

`POST /admin/organizers/:id/reputation/suppress` (`@AdminOnly`, `permission.badge.manage`, audited in the
transaction) sets `suppressed`; the database refuses a suppressed row holding a recognition, and the reputation
upsert never writes the suppression columns, so the nightly run cannot undo it. `restore` clears it and rescores.
`EARNED_BADGES` never revokes a badge an administrator granted nor re-awards one an administrator revoked.

### 13. `remove_content` is delegated (q292)

It joins `DELEGATED_ACTIONS`; `EventCommentEnforcementListener` (`comment`) and `DiscussionEnforcementListener`
(`discussion`, post or reply) apply it through the same removal path the organizer uses, idempotently.

## Consequences

- Two report records exist for a comment or discussion report (trust's case, the local queue row). If trust is
  unreachable after the local check the request fails; if the local insert fails after trust succeeds, the case
  stands without a queue row (logged, not rolled back — trust's transaction is its own).
- Event chat messages obey group-chat rules, including the free DM cap and "a block with any participant refuses
  a send" (q289, open).
- `remove_content` on media, reviews and messages is published and applied by nothing (q292, open), which the case
  shows as delivered to the bus.
- The reputation formula and every threshold are working values (q294, q297); changing them is a config write and
  an amendment here.
- Statistics' "left in 30 days" is approximated from `updated_at` (q296).

## Alternatives considered

- **One shared "community posts" module for comments and discussions.** Rejected: each needs its parent's
  visibility and moderation rules, and a module that knew events and groups would have to read both.
- **Copying the attendee list into the chat at publish.** Rejected: it puts people into conversations they did not
  open and churns membership on every RSVP (§7).
- **Leaving a failing signal source out, as the calendar registry does.** Rejected for reputation and statistics
  (§11).
- **A flag per capability defaulting off.** Rejected: no document names one, and the flag catalogue admits only
  named keys (q283).
