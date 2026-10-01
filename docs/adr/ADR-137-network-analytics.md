# ADR-137 — A Pro Network's analytics and member export

- **Status:** Accepted
- **Date:** 2026-09-30
- **Task:** P100c · TASK-100c
- **Refs:** PRD `NET-1`, `ANA-1` · feature map §27 row 2 ("member analytics/exports"), §34 · PDD §4 (`analytics`,
  `group`, `event`, `rsvp`), §5.1 · ADR-112 (broadcasts), ADR-115 (analytics), ADR-135 (Pro Networks),
  ADR-136 (network events and broadcasts) · PRD §12 q692, q714, q918–q922

## Context

§27 row 2 gives a Pro Network "member analytics/exports". ADR-115's analytics are a fact table filled by
owning modules (`AnalyticsSourceRegistry`), read per subject: `business`, `group`, `product`, or the platform.
A network's figures cross three owners — its members are `group`'s rows, its events `event`'s, its RSVPs
`rsvp`'s — and none of `event` or `rsvp` may read `network_groups`. Summing the groups' facts at read time
would count somebody in three of the network's groups three times, and would credit a group's history to
whichever network it is in today.

The member export already existed: ADR-136 made `network` a broadcast subject, and every subject's audience
can be exported (ADR-112 §6).

## Decision

### 1. `network` is an analytics subject, and the network dashboard reads it

`ANALYTICS_SUBJECT_TYPES` gains `network` (migration `1789009600000-NetworkAnalyticsSubject` re-creates
`analytics_facts_subject_type_check`, the P75 rule). No new source: each owner adds the subject to the
figures it already answers. The `network` dashboard (`ANALYTICS_DASHBOARDS.network`) draws the network's
groups, members, joins and departures, events created/published/cancelled (sliced by kind) and RSVPs, check-ins,
no-shows and waitlist joins, with the no-show rate. It is not one of §40's dashboards (that console is TASK-100g).

### 2. Members are people, counted by the group module

`group`'s source adds `network.members`, `network.members_joined`, `network.members_left` and
`network.groups`, all with the `network` subject alone (a platform total of network members would count a
person once per network). One query builds the set of `(network, person)` pairs at the start and at the end
of the day — a member of a group that was active in the network at that instant — and a `FULL JOIN` of the two
answers the level and both flows. A group joining brings its members in as new members (q918).

### 3. Events and RSVPs are tagged with the network their group was in that day

The group module exports `NETWORK_ANALYTICS.networksOfGroupsDuring(from, until)`: the network each group was
active in at some point that day, from `network_groups.joined_at`/`ended_at`. The event and RSVP sources ask it
once per day and add `network` to each row's subjects, so `analyticsFactsOf` fans the row out to the platform,
the group and the network, and the platform total stays the sum it was. A `network` event counts for its own
`network_id`, once. Tickets carry no `network` subject (q919).

### 4. Reading: the group's verb at the network's scope

`GET /networks/:networkId/analytics` and `…/export` mirror the group's routes: `permission.group.analytics`
at the network (the Network Admin role carries it there; ADR-135's reach is downward only, so a member group's
organizer is refused) and `@Requires('analytics.pro')` on the export, asked of the reader (q920).

### 5. The member export is the broadcast audience export

No second route: `GET /broadcasts/audience/export?subjectType=network&audience=members` is the network's
member list — each person once, `csvCell`-quoted, no address (q692, q921). This task adds its scope tests.

### 6. Network API keys are split to TASK-100h

The public API's applications, billing, alerts and leads are a business's throughout, and `api.access` is a
`business`-audience capability no network founder holds (q922).

## Consequences

- A figure the network dashboard shows is computed where its rows live; no module reads another's table.
- A recomputed day is attributed to the network of that day, never today's.
- Adding a network figure from another owner is that owner's change alone: ask `NETWORK_ANALYTICS` and add
  `network` to the metric's subjects.
- `NETWORK_ANALYTICS` is answered per day, not per row: one query of `network_groups` per source per day.

## References

`packages/contracts/src/analytics.ts` · `apps/api/src/modules/group/analytics/group-analytics.source.ts` ·
`apps/api/src/modules/group/networks/network-analytics.{port,provider}.ts` ·
`apps/api/src/modules/{event,rsvp}/analytics/*-analytics.source.ts` ·
`apps/api/src/modules/analytics/analytics.controller.ts` · `apps/api/test/integration/analytics.integration.test.ts` ·
`apps/api/test/modules/group/network-analytics-export.test.ts`
