# `business` module

**PRD areas:** `BIZ-*`, and `CFG-2`'s business-team half · **Implemented by:** P19 · TASK-019;
**opened by P13 · TASK-013** with the team surface · **Source of truth:** PDD §4 · Feature map §7, §38 ·
`docs/adr/ADR-020-rbac-and-impersonation.md`

Listings, claims, verification, hours engine, products, venue capability, submissions queue — and, today,
the team that works on one.

## Status

**One slice, and it is a role surface rather than a business one.** P13 ships
`/api/v1/businesses/:businessId/team` because feature map §38's "team invite/remove, location access, job
title, per-module access" is a `user_roles` question: a team member is a grant at business scope, and
everything it needs — the eight-rung ladder, the scoped permission check, the audit — is P13's work. Waiting
for P19 would have meant shipping the RBAC engine with its business half untested.

| File                             | Role                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `business-team.controller.ts`    | `/businesses/:businessId/team` — list, invite, remove                     |
| `dto/business-team.dto.ts`       | the boundary; role keys validated against the shared catalogue            |
| `business.module.ts`             | one controller, no entity — `businesses` is P19's table                   |

## How the scoped check works

```ts
@RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })
```

`RolesGuard` reads that route parameter and asks `RbacService.can(userId, permission, businessId)`, so an
Owner of one business cannot touch another's team. A Super Admin passes because their grant is
`scope_id NULL`, which the resolver reads as every scope — with no special case anywhere.

**Nobody can bootstrap the first Owner here**, and that is intentional: granting requires holding
`permission.team.manage` on this business already, so the first grant comes from a Super Admin
(`permission.role.assign`) or, at P19, from the claim flow that creates the business.

## Known and deferred

- **`businesses` does not exist yet.** So the team routes cannot check that the id names a real business,
  and they do not pretend to: `user_roles.scope_id` carries no foreign key (see the entity), and P19 adds
  the existence check when there is a table to check against. What is enforced today is the part that
  matters — who may make the grant.
- **`modules` narrows and never widens.** An empty list means everything the role allows; a non-empty one
  keeps only the permissions whose dashboard section is listed. The role always grants.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `business.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- This module holds no table of its own yet; it reaches `RbacService` through the `@Global()` `ConfigModule`,
  which is the dependency direction the module rule asks for.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) from P19 onward and emits a domain
  event. The team routes are RBAC-gated instead, like every other role surface — a `@Requires` with no
  resolver behind it would read as enforcement while enforcing nothing.
- Product rules belong in the `config` table (PDD §21), never as constants here.
