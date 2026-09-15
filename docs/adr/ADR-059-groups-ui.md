# ADR-059 — The groups UI reads what the API decides: a per-group `/me/groups` drives a permission-drawn organizer console, the consumer pages render `hiddenForViewer` as notices, and four small reads were added rather than inferred

- **Status:** Accepted
- **Date:** 2026-09-14
- **Task:** P51 · TASK-051
- **Refs:** PRD `GRP-1`, `GRP-2`, `GRP-3`, `GRP-4` · feature map §10 (Consumer: "Join, browse", "See", "Join, answer",
  "Participate"; Business/Organizer: "Create/edit; transfer; close", "Submit", "Set", "Manage", "Assign", "View",
  "Moderate") · PDD §4 `group`, §6 · ADR-050 (groups), ADR-051 (events), ADR-058 (discussions, statistics) ·
  PRD §12 questions 299–304

## Context

`modules/group` (P42) and its discussions, statistics and reputation (P50) had no screen. The global search already
linked group results to `/groups/:slug`, which 404ed. Building the UI exposed four things the API could not yet say:

1. **Which groups an account runs, and what it may do at each.** `GET /me/roles` flattens scope on purpose;
   `GET /me/businesses` answers the question for listings only.
2. **Whether the viewer has already asked to join.** `relation` folds _pending_, _left_ and _never asked_ into
   `outsider`, which is right for privacy and wrong for the join button.
3. **Who a member is.** The directory returned user ids.
4. **A group's events.** Search has no group filter and the event module had no list.

It also found two defects: `GroupSchema`/`GroupMemberSchema` in contracts described the database row rather than the
response (nothing parsed with them), and `MemberListQueryDto` answered 400 to the single `?status=` a page sends.

## Decision

### 1. Four reads, no new write

`GET /me/groups` (group module) mirrors `MeBusinessesController`: group-scoped grants with a scope, permissions from
`permissionsForGrants`, deleted groups omitted. Unlike businesses it needs no second source — a group transfer
grants the new Primary Organizer before it moves the column. `GET /groups/:groupId/members/me` answers relation plus
membership row. `displayName` joins each member through `PROFILE_NAMES`. `GET /groups/:groupId/events` lives in
**`modules/event`**, which owns the table, and applies `EventAccess.canView`'s group rule through `GROUP_EVENTS`; it
returns a summary with nothing per-viewer on it. None mutates, so none needs `@Requires`.

`GroupResponse.hiddenSections` is added **for the organizer relation only**: an organizer's `hiddenForViewer` is always
empty, so the privacy form could not otherwise show what is set.

### 2. The contracts schema is the wire, and both apps parse with it

`GroupSchema` and `GroupMemberSchema` were corrected to the response shape, and every read in `apps/web/src/lib/server/groups.ts`
and `apps/business/src/lib/server/groups.ts` goes through a schema. `.strict()` form-input schemas
(`GroupCreateInputSchema` … `OrganizerGrantInputSchema`) carry **ceilings only** — the product limits
(`group.membership_questions_max`, `group.slug_rules`, `group.allowed_domains`) stay config rows the API resolves.

### 3. The organizer console is drawn on permissions resolved at the group

`/g/:groupId` sections are `lib/group-nav.ts` nodes naming permissions (any-of), never roles, tested against the
catalogue: the Primary Organizer sees all eight sections, a Co-Organizer no Organizers or Manage, an Event Host the
overview alone. Every Server Action re-reads `/me/groups` (`authoriseGroup`) before it writes; the API's
`@RequiresPermission(…, { scopeParam: 'groupId' })` is still the refusal. Creating a group relays a `plan` denial in
words, because on a fresh deployment that is every request (q219, q299). Irreversible moves (going private, transfer,
delete) require a ticked confirmation the action checks.

### 4. The consumer pages render the API's privacy decision, never their own

`/groups` is `GET /search?types=group`, so a private group cannot appear. A group tab whose section is in
`hiddenForViewer` renders a notice ("the organizers keep this to members") instead of an empty list; `memberCount:
null` renders "Members are private", not zero. The join control is one of seven states (`joinStateOf`) derived from
status, relation and membership. The member directory needs a session whatever the privacy (q300), so a visitor is
offered sign-in.

### 5. The acceptance test drives both apps

`apps/business/e2e/groups-flow.spec.ts` runs the organizer in the dashboard and the member in `apps/web`
(`WEB_E2E_BASE_URL`), in separate contexts. The reviewer's approval is `POST /admin/groups/:id/decision` as a
Community Manager, because the Super Admin groups console is TASK-055's.

## Consequences

- An organizer account still cannot be made without an operator (q299); the spec comps one by SQL, and says so.
- Names show as "A member" for accounts without a `profiles` row (q301); the Primary Organizer is not a member (q302).
- Branding is a placeholder (q303); event entries on a group page are not links until P52.
- The not-found page streams with status 200 on `/groups/*` as on `/biz/*`, so specs assert the page, not the status.
