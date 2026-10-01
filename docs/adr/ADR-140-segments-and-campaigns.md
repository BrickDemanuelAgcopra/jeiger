# ADR-140 — Saved segments and campaigns

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P100e · TASK-100e
- **Refs:** PRD `NET-1`, `NOT-1` · feature map §27 row 3 ("member segmentation & campaigns"), §32 ("custom
  segments", "segment builder") · PDD §4 (`notification`, `group`, `rsvp`, `profile`), §5.1, §12, §21 ·
  ADR-112 (organizer broadcasts), ADR-135 (Pro Networks), ADR-136 (the network broadcast), ADR-103 (attendance) ·
  PRD §12 q690, q704, q930–q935

## Context

§27 sells a Pro Network "member segmentation & campaigns"; §32's Super Admin column names a "segment builder".
P88a built organizer broadcasts — a sender that asks the module owning the people who an audience is
(`BroadcastAudienceRegistry`), throttles per subject and per sender, fans out a page at a time and keeps campaign
figures — and its only "segment" is a hand-picked list of at most 500 people (q704). P100b added the network as a
broadcast subject and left the saved segment open (q690: "a broadcast feature or a networks feature?").

TASK-100e names the rules — group, joined within, attended, RSVP status, topics — and asks that they be "a closed
rule vocabulary in contracts, resolved by the owning module's source". Those facts live in four modules' tables:
memberships in `group_members`/`network_groups`, check-ins and answers in `rsvps`/`event_waitlist_entries`,
interests in `profile_field_values`. The notification module may read none of them.

## Decision

### 1. A segment is a broadcast audience; a campaign is a broadcast to one (q690)

A saved segment is a row of `broadcast_segments` — a name and the rules as JSON over **one group's or one
network's members** — owned by the notification module beside the broadcasts it addresses. A campaign is
`POST /broadcasts` with `audience: { kind: 'segment', segmentId }`: the same sender, the same two throttle
windows, the same campaign figures and recipient page. Nothing about campaigns is a second pipeline.

Who may save, read, count, change or delete a segment is the subject source's `mayBroadcast` — the people who
may send a campaign are exactly the people who may define its audience (`permission.group.broadcast` at the group
or at the network). An event holds no segments: its people already have names (q930), and its source registers
no `segmentScope`.

### 2. The rules are answered by their owners, as filters over candidates

`SEGMENT_RULE_KINDS` in contracts is the vocabulary; `SegmentRuleRegistry` (a dependency-free provider of the
global `NotificationModule`) maps each kind to a **resolver** its owner registers on init:

| Rule                      | Resolver              | Reads                                                                    |
| ------------------------- | --------------------- | ------------------------------------------------------------------------ |
| `group`, `joined_within`  | `GroupSegmentRules`   | `group_members`                                                          |
| `attended`, `rsvp_status` | `RsvpSegmentRules`    | `rsvps`, `event_waitlist_entries` (+ `EVENT_RSVPS` to validate an event) |
| `topics`                  | `ProfileSegmentRules` | `profile_field_values` (public `interests` only)                         |

A resolver is **handed candidates and narrows them** — it is never asked to enumerate anybody. The population is
always the subject's own members, paged by the subject's broadcast source in its keyset order, so a network
segment names each person once (the network audience is already distinct) and nothing can reach past the
subject's people. Each rule is asked within a **scope**: the group, or the network's active, approved groups
_now_ (`segmentScope`). The rules are ANDed, each kind at most once (q931), and the registry asks each rule only
about the survivors of the previous one.

A resolver also `validate`s what only it can judge — a picked group must be one of the network's, an event must
be the subject's — returned as field errors bound to the rule (`rules.1.groupIds`).

**Fails closed.** A rule nothing answers throws at resolution (and is an `unavailable` field error at save); a
resolver whose read fails throws, so a fan-out page is retried rather than sent to fewer people.
`ProfileSegmentRules` has its own query for that reason: `PROFILE_ATTRIBUTES` answers an empty map on a failed
read, which is right for advisory insights and wrong for a campaign. A second registration for a kind warns and
replaces (q717's boot-crash lesson).

### 3. A campaign freezes its rules, and reads its people when each page runs

At send the segment is resolved for its count (`targeted`) and its rules are copied onto the broadcast row
(`organizer_broadcasts.segment_rules`, with `segment_id` set null if the segment is later deleted). Each fan-out
page reads a page of the subject's members and narrows it by the **frozen** rules, asked against the data as it
is then — the P88a rule that somebody who left since the send is not messaged — so editing a segment changes the
next campaign, not one in flight. The sender is left out as for every audience. A page may address fewer people
than it read; the cursor is still the members'.

### 4. Gating, limits and erasure

- `broadcast_segments` flag (`gates: []`, seeded off), asked at save, change, count and a send to a segment, which
  also asks `organizer_broadcasts`. List, read and delete are not behind it. §29 sells no tier of segmentation,
  so the routes are waived `universal` like the broadcasts' (q933).
- `broadcast.segments_max_per_subject` (50, working default) counted under an advisory lock per subject; names
  unique per subject case-insensitively (a unique index on `lower(name)`).
- Wire bounds in contracts: five rules (one per kind), 200 groups, 20 interests, 3,650 days, a 120-character name.
- A segment is its subject's: erasing its author clears `created_by`/`updated_by` and keeps it; the data export
  lists the segments the account saved.

### 5. Routes

`/broadcast-segments` — `GET` (a subject's list), `POST` (save), `POST /count` (an unsaved definition's live
count), `GET/PATCH/DELETE /:id`, `GET /:id/count`. Its own path because `BroadcastsController` owns
`GET /broadcasts/:id`, and two controllers with overlapping patterns resolve by registration order.

## Consequences

- A count walks the subject's members a thousand at a time with up to five filter queries per page; for a very
  large network the builder's live count is seconds, not milliseconds. No cache: a stale count is worse than a
  slow one for a sender about to message people.
- `topics` matches **public** interests only, so a segment by interest under-counts people who keep theirs private
  (q935) — the price of not letting a count disclose a hidden answer.
- `joined_within` over a network means new to the network (the first active membership in its groups), not new to
  any one group (q932).
- The migration adds two nullable columns and widens a CHECK; the release before it never writes `segment` and
  never reads the new columns, so a rollback is safe. Rows with `audience_kind = 'segment'` read by that release
  would show an audience its type does not name — only once the flag has been switched on.
- Screens: TASK-100k built the dashboard's builder and campaigns (`apps/business` Segments sections and the composers'
  saved-segment audience, q948–q950); TASK-100g is the Super Admin console's ▸ Segments. The builder's live count is
  asked 600 ms after the boxes stop changing, so the cost above is paid once per pause, not per keystroke.

## References

`packages/contracts/src/segments.ts`; `apps/api/src/modules/notification/broadcasts/segments/`;
`apps/api/src/modules/group/segments/group-segment-rules.ts`;
`apps/api/src/modules/rsvp/contributors/rsvp-segment-rules.ts`;
`apps/api/src/modules/profile/directory/profile-segment-rules.ts`;
`apps/api/src/migrations/1789009800000-BroadcastSegments.ts`;
`apps/api/test/integration/segments.integration.test.ts`.
