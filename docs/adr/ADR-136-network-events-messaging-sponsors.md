# ADR-136 — Network events, network broadcasts and network sponsors

- **Status:** Accepted
- **Date:** 2026-09-30
- **Task:** P100b · TASK-100b
- **Refs:** PRD `NET-1`, `EVT-1`, `NOT-1` · feature map §11 ("network/multi-group"), §25 row 5, §27 row 2,
  §32 ("network broadcast") · PDD §4 (`event`, `group`), §5.2, §12 · ADR-051 (event kinds), ADR-112
  (broadcasts), ADR-135 (Pro Networks) · PRD §12 q690, q914–q917

## Context

ADR-135 built the Pro Network: a network, its groups and its admins, whose grant reaches the network's
groups while the network is approved. Three things §27 row 2 names were left for this task: "network/
cross-group events", "cross-group messaging" and "sponsors". All three were **catalogued and unreachable**:

- `EVENT_TYPES` has had `network` since P43, with `event.create.network` and the `network_events` flag —
  and a `network` event was an ordinary event of one group, or of none;
- `BROADCAST_SUBJECT_TYPES` stopped at `group` and `event`, with q690 promising a `network` source;
- `SPONSOR_SCOPES` has had `network` since P82, and `ORGANIZER_SPONSOR_SCOPES` allowed only `group`.

The acceptance: a member of group A sees a network event of groups A+B; a member of C does not unless C is
public; a network broadcast reaches each person once.

## Decision

### 1. A network event is a row of its network, placed in several of its groups

`events` gains `network_id` and `network_group_ids uuid[]`. The **first** listed group is the home group and
is also `group_id`. Three CHECKs hold the shape — both or neither, only the `network` kind, the home first
(this one `COALESCE`s: a NULL comparison passes a CHECK, and the integration suite built both the null
home and the empty list that would have slipped through). A GIN index answers "this group's events" for
every group listed.

Why a column rather than a child table: the list is written once at create (and copied onto a series'
occurrences), read whole by every visibility question, and asked one question by one listing.

Why the home group is `group_id`: every surface that knows nothing of networks and asks only "which group
is this event in?" then applies at least that group's rule. A surface nobody updated fails toward privacy.

**The network runs it.** Create, publish and edit ask `permission.event.create` / `.edit` **at the
network** — verbs the Network Admin role already carries — and only while the network is approved
(ADR-135's rule: a suspension takes the power away, a reinstatement gives it back). A participating group's
own organizers see the event and do not change it (q915). A host holds `permission.event.host` at the
network or at any one of its groups. Every group must be active in the network and approved **at create
and again at publish**; after that the list is fixed (q914).

### 2. Who sees it: the private-group rule per participating group

`networkEventAudience` (contracts, property-tested) answers `nobody` while the network is not approved or no
group is, `everyone` when an approved group is public, `members` otherwise — and for `members` a viewer is
admitted by any approved group that would admit them to its own events (an active member or an editor there).
The acceptance's "a member of C … unless C is public" reads as this rule: C is not one of the event's groups,
and a public group **among the event's own** is what opens it (q914).

One service, `NetworkEventRules` in `modules/event/network/`, answers create, publish, edit, view, hosting,
announcement, a group's list and the index — five surfaces, one opinion. `EventAccess.canView` and
`canEdit` delegate to it for a network row, so every surface that already asks `EventAccess` (the page, RSVPs,
the waitlist, comments, chat, media, calendars, the public Events API) follows with no edit. The mutation
check disabled that one delegation and four of seven acceptance tests failed.

`isNetworkEvent` tests the column **types**, not `!== null`: a row built by hand or read through a projection
that predates the columns carries `undefined`, and treating that as a network event would have routed every
such row through the network rules.

Facts about the network cross the module boundary through `NETWORK_EVENTS` (group module, `@Global()` like
`GROUP_EVENTS`): a network's status and name, and its active groups. The event module reads no network table.

### 3. The lists and the index follow the same rule

A group's event list finds a network event from every group it runs in and drops one the network's state
hides (its `total` still counts it). The index lists exactly the `everyone` events. A network's decision does
not reindex its events: the page refuses at once, and the index catches up at the event's or a group's next
reindex (q914).

### 4. Cross-group messaging is the `network` broadcast subject

`BROADCAST_SUBJECT_TYPES` gains `network` (`members` and `custom`); `organizer_broadcasts_subject_type_check`
is re-created (P75) in a migration of its own, apart from the events columns, so the twelve suites that hand-list the event migrations apply only the latter — found when their run said `column "network_id" … does not exist` (P86c's drift, again). `NetworkBroadcastAudience` registers into `BroadcastAudienceRegistry` from the group
module. Its people are one `WITH reached AS (…)` — every active member of a group active in the network and
itself approved — shared by the count, the keyset page (`SELECT DISTINCT user_id … ORDER BY user_id`), a custom
segment's check and the export (how many of the network's groups, first joined). **Each person once** is the
`DISTINCT` under the keyset, proved at every page size from one up with somebody whose two rows straddle a page
boundary; removing `DISTINCT` fails it. Who may send is `permission.group.broadcast` at the network. The
throttle needed nothing: its subject window is per subject. A network has no consumer page, so the recipient's
"open" link is absent (q916).

### 5. Sponsors at the network's scope

`/networks/:networkId/sponsors` is the group's five routes with `permission.network.manage` at the network,
`@Requires('sponsors')` on adding and editing, the same `SponsorService`, queue, URL policy and cap. The network
page carries the approved ones while the network's **founder** holds `sponsors` — the group page's rule with the
founder in the Primary Organizer's place (q917).

## Consequences

- The `network` kind finally means something; its create now **requires** a network and two or more of its
  groups. An older `network` row (neither column) keeps its old meaning — an event of its group or none.
- A group's organizers see, and do not run, the network's events in their group.
- Templates hold no group, so applying a `network`-kind template is refused until a later task carries a
  placement through the apply.
- Nothing notifies a network's members of a network decision; the index lags a network suspension (q914).

## References

`packages/contracts/src/{event.ts, broadcasts.ts, business-page.ts, networks.ts}`;
`apps/api/src/migrations/{1789009500000-NetworkEvents.ts, 1789009510000-NetworkBroadcastSubject.ts}`;
`apps/api/src/modules/event/network/network-event-rules.ts`;
`apps/api/src/modules/group/networks/{network-events.port.ts, network-events.provider.ts,
network-broadcast-audience.ts, network-sponsors.controller.ts}`;
`apps/api/test/modules/group/network-events.test.ts`;
`apps/api/test/integration/network-events.integration.test.ts`.
