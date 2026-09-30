# ADR-135 — Pro Networks: a network grant reaches its groups through a scope-parent registry

- **Status:** Accepted
- **Date:** 2026-09-30
- **Task:** P100a · TASK-100a
- **Refs:** PRD `NET-1` · feature map §10 (roles: "Network Admin"), §27 row 2 · PDD §4 (`group`), §5.2,
  §6 · ADR-020 (RBAC), ADR-050 (groups) · PRD §12 q906–q913 (and q690)

## Context

Feature map §27 row 2 is the Pro Network: "create, profile, logo, header, description, links, unlimited
groups, network admins, local organizers, sponsors, network/cross-group events, cross-group messaging,
member analytics/exports, API", with a Super Admin column of "Approve/manage, entitlement, limits, privacy
controls, keys". TASK-100 carried that row, the registration form builder, segmentation and campaigns, a
network dashboard and two admin consoles. That is seven surfaces, so the line was split (P97–P99's overflow
rule). 100a is the core, and its acceptance is **cross-group visibility tests**.

Much of the row was already catalogued and unreachable. The unreachable parts:

- `ROLE_SCOPES` has had `network` since P13;
- the `network.admin` role carries `permission.network.manage` plus ten of §10's organizer verbs;
- `SPONSOR_SCOPES`, `SERVICE_AREA_OWNER_TYPES` and the flag context's `networkIds` all name networks;
- the `network` event kind has its key and flag;
- the feature key `network.create` exists.

What never existed: a `networks` table, anything granting a network role, and any way a network grant
could answer a question asked **at a group**. `grantAllows` matches a grant's scope id to the asked scope
exactly, so a Network Admin's `permission.group.edit` at the network was true nowhere that mattered.

PDD §4 has no `network` module. The `group` row owns "Groups, membership, roles/RBAC".

## Decision

### 1. A network grant reaches a group through one hook in `RbacService.can`

`RbacScopeParentRegistry` is a new, dependency-free provider of `ConfigModule`. A module registers
`{ name, parentsOf(scopeId) }` in its own `onModuleInit`, the `DataRightsRegistry` shape.

`RbacService.can(userId, permission, scopeId)` first asks the exact question. When the answer is no and a
scope was named, the pure `grantsReachingChildren(grants, permission)` (contracts) picks the caller's grants
whose **role scope is `network`** (`PARENT_ROLE_SCOPES`) and that carry the permission.

- If there are none, the answer is no and **no query runs**. That covers every consumer and every organizer
  without a network role.
- Otherwise the registry is asked for the scope's parents, and the answer is yes when one of those grants
  names one of them.
- A throwing lookup answers **no**, the service's fail-closed posture.
- The platform-wide question never goes through a parent.

The group module registers `parentsOf(groupId)`: the networks where the group is `active` **and** the
network is `approved`.

As a result, every surface that already asks "may this person run this group" follows with **no edit**:
`GroupViewerService.relationOf`, the media owner, `EventAccess.canEdit/canView`, the broadcasts source's
`permission.group.broadcast` and the organizer console. The acceptance test proves this against the real
`RbacService`, the real registry and the real surfaces.

Three alternatives were rejected:

- **Copying a Network Admin's grant onto each group.** It creates rows to keep in step on every join,
  leave, suspension and admin change, and a missed one is a stranger who still runs a group.
- **Teaching `grantAllows` about groups.** It is pure and catalogue-only; a hierarchy is data.
- **Asking the network separately in each surface.** Twelve places to forget.

### 2. Reach exists only while the network is approved

A network is created `pending` and its founder is granted `network.admin` after the commit (the
`grantPrimaryOrganizer` reason). §27's "Approve/manage" is `POST /admin/networks/:id/decision`
(approve/reject/suspend/reinstate) under `permission.enterprise.manage`, audited in its transaction. A new
non-mutating `permission.enterprise.read` lets the Read-only Auditor see the queue (the P55 split).

`REACHING_NETWORK_STATUSES` is `['approved']`. Suspending a network removes every admin's reach at once,
and reinstating restores it, with **no grant touched**. A closed network lets every group go
(`endLiveMemberships`). There is no auto-approve switch (q913).

### 3. Both owners consent, and a group is in one network

A network **invites** (`permission.network.manage`). The group's **Primary Organizer** answers
(`permission.group.transfer` at the group — the one verb only they hold, which a Network Admin's reach never
confers). An inviter who holds both joins at once (q907).

`network_groups` keeps one row per invitation, with a history of `declined`/`removed`/`left`. Two partial
unique indexes hold what a service could only race:

- one `active` row per group — one network per group (q906);
- one live row per network and group.

The service checks first for a better message and maps the index's violation to the same 409. Every move
locks the network and then the row (the P47 order).

"Unlimited groups" means no group cap. The only limit is `network.admins_max` (25, q909), counted under the
network's lock, which is held across `RbacService.grant`; the last admin cannot be removed. "Local
organizers" are derived from the groups' own organizer grants (q908).

### 4. The profile follows the group's rules

A network reuses the group's rules: `group.slug_rules`, the two lengths, `group.max_social_links`,
`group.allowed_domains`, and `sponsor.url_policy` for the website. Its logo and header must be its own
photos: `MEDIA_OWNER_TYPES` gains `network`, the CHECK is re-created, and the seeded
`media.public_owner_types` gains it where nobody edited it (q912).

Founding is `@Requires('network.create')` behind the new flag `pro_networks`, seeded off; an approved
network keeps working with the flag off. Editing and running what you made carries `@RequiresPermission`
at the network rather than `@Requires()` (P87b).

## Consequences

- **The hook applies to every other network-scoped permission too.** Any later network-scoped role or
  permission reaches the network's groups, as long as the role carries it. Only `network` is a parent scope
  today; a business hierarchy (TASK-101) could register one more contributor rather than inventing a second
  mechanism.
- **Parent lookups are not cached.** They cost one indexed query per `can()`, and only for Network Admins.
  A join, a leave or a suspension therefore takes effect on the next request, with no cache to invalidate.
- **The same rules hold for Network Admins as for Co-Organizers.** A Network Admin inherits a Co-Organizer's
  verbs at every group, and the rules that already bound Co-Organizers (e.g. q907's transfer) bound them too.
- **Deferred to later parts:**
  - TASK-100b — network events, the `network` broadcast subject, network sponsors;
  - TASK-100c — analytics, exports and API keys;
  - TASK-100d/e — the form builder, segments and campaigns;
  - TASK-100f/g — the consoles.
- **Unchanged:** `FlagContext.networkIds` is still unpopulated (q911).

## References

- Implementation:
  - `packages/contracts/src/networks.ts`
  - `packages/contracts/src/rbac.ts` (`PARENT_ROLE_SCOPES`, `grantsReachingChildren`, `permission.enterprise.read`)
  - `apps/api/src/modules/config/rbac/rbac-scope-parent.registry.ts`
  - `apps/api/src/modules/group/networks/`
  - `apps/api/src/migrations/1789009400000-CreateProNetworks.ts`
- Tests:
  - `apps/api/test/modules/group/network-visibility.test.ts` (the acceptance)
  - `apps/api/test/integration/networks.integration.test.ts`
