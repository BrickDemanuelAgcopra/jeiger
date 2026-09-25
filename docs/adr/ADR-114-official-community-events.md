# ADR-114 — Official community events: the community team's, asked of switches, free and standalone

- **Status:** Accepted
- **Date:** 2026-09-25
- **Task:** P88c · TASK-088c
- **Refs:** PRD `SOC-4` · PDD §4 (`event`), §6 (the `can()` pipeline) · feature map
  §19 ("Community Managers, official community events"), §11 ("community
  (official)"), §38 (role "Community Manager"), §40 (`Events ├ … ├ Community/Elite`)
  · ADR-051 (P43's event kinds) · ADR-063 (P55's community console) · ADR-112
  (P88a's broadcasts) · PRD §12 questions 220, 543, 700–703

## Context

Feature map §19 gives the feature one row:

> Community Managers, official community events | Attend | — | Staff
> permissions, events CMS | Y

So the consumer attends, the organizer column is empty, and the Super Admin
column asks for a staff-run CMS. What already existed:

- the `community` event kind, with `event.create.community` and the
  `community_events` flag (seeded off) in `EVENT_TYPE_RULES` since P43;
- `EventService.create` refusing that kind unless the caller holds
  `permission.community.manage` (P43), through `POST /events` — whose
  `@Requires({ anyOf, select })` asks the **caller's plan** for
  `event.create.community`, and whose publish route spends the caller's
  `events.per_month`;
- the `community_manager` role holding `permission.community.read`,
  `permission.community.manage` and friends (P13, P55), and described as
  "official groups and events, organizer relations, platform broadcasts";
- P55's read-only `/admin/events?type=community` list (§40's Community/Elite);
- P88a's `BroadcastAudienceRegistry` with an `event` subject whose broadcast
  rule is `EVENT_RSVPS.roleOf` — editor or host.

Two things in that list are wrong for an event that is the **platform's**. The
plan asked is a Community Manager's personal subscription: on a fresh install
every cell of the matrix is empty (q33), so the community team could not make an
official event at all, and if an administrator granted the cell, each official
event would spend one employee's monthly allowance. And the organizer rule made
the creating staff member the event's only editor — a colleague could not
answer its waitlist, run its door or message its attendees, and the creator kept
all of that after leaving the team.

## Decision

### 1. The team runs it

`EventAccess.canEdit` answers an official event with
`permission.community.manage` (global scope) **and nothing else** — not the
organizer rule, not a group. Every surface that asks "editor?" follows: the edit
routes, the RSVP consoles and the door (`EVENT_RSVPS.roleOf`), and the event's
broadcasts. `events.organizer_user_id` still names the staff member who created
it, because the column is NOT NULL and the audit trail wants a person; it
confers nothing (q703).

### 2. It is asked of the switches, never of a staff member's plan

An official event is created and published **only** through
`/admin/community/events` (`@AdminOnly()` + `@RequiresPermission
('permission.community.manage')`), which marks the `EventActor` `staff: true`.
`EventService` refuses the kind through any other door — a consumer create, a
copy, a template apply, the consumer publish — with 403 `not_permitted`, and
refuses the console anything but that kind. The capabilities an official event
needs are asked at **`can()`'s flag step alone** (`FlagsService.allowsFeature`),
for the **event's** country (its location's), never the staff member's:
`event.create.community` at create and publish, and `event.online` /
`event.hybrid` for a non-in-person format. The refusal is `RequiresGuard`'s
shape (`capability`, `reason: 'flag'`), so a console renders one refusal.

The flag stops **new** official events — create and publish — and never an edit,
a cancellation, an archive or a restore (P82b). The console's publish spends
nobody's `events.per_month`.

Edit, cancel, archive, restore and delete are on the console too, so the admin
app needs no second client, and remain reachable through the event's ordinary
routes, which now admit the team (§1). The consumer `PATCH` reaching an official
event is held to the same rules as the console's (§3 and the format switch),
because the **kind** decides, not the route.

### 3. It is free and books no venue

A paid event's ticket money is paid out to `organizer_user_id`
(`PAYOUT_ACCOUNTS`, P86b) and a venue booking's deposit is charged to it (P77a),
so either would move the platform's money through one employee's personal
account. `OfficialEventRules.assertShape` refuses `isPaid: true` and a venue at
create and edit, and the console's DTOs do not accept the fields at all, so the
whitelisting pipe answers 400 before the service is reached. Nothing names a
payee for the platform (q701).

### 4. It is standalone

A group event is its group's organizers' to run (`permission.event.edit` at the
group). An official event inside somebody's group would have two sets of editors
and no rule between them. §38's "official groups" are not built — no column, no
flag, no decision (q702) — so an official event belongs to no group and is not
made from a product-card draft.

### 5. "Platform broadcasts" are an official event's broadcasts — no new population

The task named registering a subject in P88a's registry rather than building a
second fan-out, and said the population must be recorded before it is built. It
is recorded (q700) and **nothing new is registered**: §1 makes every Community
Manager an editor of every official event, and P88a's `event` source already
answers "may this account broadcast to it?" with `roleOf`. So the community team
can message an official event's attendees, Going, Maybe or waitlist, through
`POST /broadcasts`, under the same throttle, campaign record and export. A
platform-wide population — every account, a city, a category's followers — is
**not** built: §32's broadcast rows are organizer audiences, and a message to
everybody is a marketing campaign that §35's "announcements & seasonal
campaigns" (`CMS-1`, P90) owns and that marketing opt-in governs.

### 6. `GET /admin/community/events/rules`

What the console may offer: the `community_events` switch and the format
switches resolved globally (the P55 posture: a per-country rollout is System ▸
Feature Flags' to show, and the create asks again for the event's country), the
three fixed answers (free, no venue, standalone), and the editor's limits from
the same `formRules` helper the consumer form reads. `permission.community.read`,
so the Read-only Auditor sees it. Reading the events themselves stays P55's
`/admin/events?type=community`.

## Consequences

- A fresh install still makes no official events: `community_events` ships off.
  Turning it on is the whole enablement — no entitlement cell is needed.
- `POST /events` with `type: 'community'` now always refuses. The guard runs
  first, so a caller whose plan lacks the key sees `capability` and one whose
  plan has it sees `not_permitted`; both are "not through this door".
- The admin route sweep's comment "PDD names no admin transition on an event"
  gains its one exception, stated where the controller is listed: the console
  is the official event's organizer, not an administrator reaching into
  somebody's event.
- An official event cannot repeat through the console; the consumer series
  route asks the editor's plan for `event.recurring` (P49), which is the same
  wrong-plan question §2 removes elsewhere. Not built; the console (TASK-088d)
  should not offer it.

## Amendment — P88f (TASK-088f): the surfaces, and who a consumer is told runs it

- **The console** is §40 Events ▸ Community/Elite in `apps/admin`. The list stays
  P55's; an official row opens `/events/community-elite/:eventId`, whose
  lifecycle controls are `officialEventActions` — `EVENT_STATUS_TRANSITIONS`
  plus the service's two extra guards (a published event archives only once it
  has ended; only a draft is deleted). The form is built from `GET …/rules` and
  has no price, venue, group or repeat control. The edit form reads the event's
  own `GET /events/:id`, which answers the organizer view because every
  Community Manager is an editor; the summary reads P55's admin row, so the
  Read-only Auditor sees the page with no control on it.
- **Who runs it, to a consumer** (PRD §12 q703). The kind is labelled "Official
  event" and the page says "Run by JEIGER Community"; nothing presents
  `organizerUserId`. The API still sends that id on the public read, which is
  the half of q703 that stays open.
- **Who a broadcast is from.** The sender's name is frozen on
  `organizer_broadcasts.sender_name` at send and carried in the push and the
  inbox copy, so hiding it on a page would leave it in every notification.
  `BroadcastSubjectDescription` gains an optional `sentAs: 'platform'`, which
  the `event` source answers for an official event, and the send then freezes
  `PLATFORM_SENDER_NAME` ("JEIGER Community") instead of the Community
  Manager's name. `sender_user_id` still records who pressed Send, for the
  team's own campaign list and the audit. A broadcast sent before P88f keeps
  the name it was sent under (q707).
- **A boost is money too.** `AdSubjectsService.assertOrganizerOwned` admitted
  whoever `organizerUserId` names, which on an official event is the staff
  member who created it — a promotion of the platform's event on an employee's
  card, q701's refusal by another door. It now refuses an official event
  (`subject_not_owned`), and the web page draws no Boost on one.
- **The consumer create page** offers `CONSUMER_CREATABLE_EVENT_TYPES` —
  `CREATABLE_EVENT_TYPES` without the official kind — because since P88c a plan
  granting `event.create.community` offered a choice whose every submit was
  refused. The organizer controls on an official event offer no Publish and no
  Copy, for the same reason.

## References

`apps/api/src/modules/event/official/official-event-rules.ts`,
`apps/api/src/modules/event/admin-official-events.controller.ts`,
`apps/api/src/modules/event/access/event-access.service.ts`,
`apps/api/src/modules/event/lifecycle/event.service.ts`,
`packages/contracts/src/admin-community.ts` (`AdminOfficialEventRulesSchema`),
`apps/api/test/modules/event/event-lifecycle.test.ts` (official community events),
`apps/api/test/modules/event/admin-official-events.test.ts`.
P88f: `apps/admin/src/lib/official-events.ts`,
`apps/admin/src/app/(admin)/events/community-elite/**`,
`apps/admin/src/actions/official-events.actions.ts`,
`apps/api/src/modules/notification/broadcasts/broadcast-audience.registry.ts` (`sentAs`),
`apps/web/src/components/events/organizer-actions.tsx`, `apps/admin/e2e/community-talk.spec.ts`,
`apps/web/e2e/official-event.spec.ts`.
