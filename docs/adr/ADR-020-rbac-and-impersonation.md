# ADR-020 — Roles, permissions, eligibility rules and impersonation

**Status:** Accepted · **Date:** 2026-09-07 · **Prompt:** P13 · TASK-013
**Requirements:** `CFG-2` (business RBAC, organizer roles, sixteen internal roles, support console, immutable audit), `AUTH-7` (suspend, ban, reinstate, impersonate, country/age eligibility)
**Refs:** PDD §6 (the `can()` pipeline), §5.2 (`admin_audit`), §15 · Feature map §1, §10, §38 · CLAUDE.md (Backend, Security) · Extends [ADR-014](ADR-014-central-settings.md), [ADR-015](ADR-015-feature-flags.md), [ADR-017](ADR-017-identity-and-sessions.md), [ADR-019](ADR-019-account-security-and-data-rights.md)

---

## Context

Since P07 every `@AdminOnly()` route in JEIGER has answered **403 to everybody**.
That was deliberate — a route added to the admin surface had to be closed the day
it was written, not audited later — but it left four consoles unreachable and
`admin_audit.actor_id` hard-coded to `null`. P13 is the prompt that makes the
admin surface real.

The design documents give the _lists_ and almost none of the mechanics. Feature
map §38 names sixteen internal roles and an eight-rung business ladder in one
sentence each; §10 names six organizer roles and two example permission keys;
`AUTH-7` names four enforcement verbs, impersonation "(audited)", and
"country/age eligibility" with no table, no keys and no semantics. What follows
is a record of the decisions taken to fill those gaps.

Two properties shaped nearly all of them. First, **an authorisation system's
failures are silent**: a role that grants slightly too much looks exactly like
one that grants the right amount until somebody uses it. Second, **the acceptance
criterion is a negative** — "Read-only Auditor cannot mutate anything" — and a
negative asserted against a hand-maintained list is a negative that stops being
true the first time somebody adds a route.

---

## Decisions

### 1. The catalogue is code; the tables are for the auditor

`ROLES`, `PERMISSIONS` and the matrix between them live in
`packages/contracts/src/rbac.ts`, exactly as `CONFIG_KEYS` and `FLAG_KEYS` do.
`roles`, `permissions` and `role_permissions` are seeded from it, and
`/admin/roles` offers **no write**.

The tables are not redundant. An auditor investigating a production incident has
`psql` and no TypeScript, and "what does Trust & Safety let somebody do" has to
be answerable there. That is also why `permissions.mutating` is a stored column
rather than a fact only the catalogue knows.

The seeder is therefore an **upsert**, inverting the rule the config and flag
seeders follow. Theirs use `DO NOTHING` because their rows are administrator
decisions a redeploy must never revert; these rows are a copy of the code, and a
copy that can drift answers the auditor's question wrongly. What a redeploy never
touches is `user_roles` — _who_ holds a role, which is the administrator decision
here and the one `admin_audit` records.

### 2. The Read-only Auditor is derived, not listed

Every permission carries `mutating: boolean`, and the Read-only Auditor's grant
is computed as "every internal-scoped permission with `mutating: false`".

The alternative — enumerating what the auditor may hold — goes stale the first
time somebody adds a permission and forgets it, and _nothing would fail if they
did_. With the derivation, a new mutating permission is outside the auditor's
grant the moment it is catalogued.

The acceptance criterion is then a **sweep over the shipped router**
(`test/admin-routes.e2e.test.ts`): it boots `createApp()`, walks every controller
Nest instantiated, and asserts that every `@AdminOnly()` route declares a
permission and that no non-GET route declares one the auditor holds. A future
prompt adding an admin controller without a permission fails there.

### 3. `@AdminOnly()` says _where_; `@RequiresPermission()` says _what_

`@AdminOnly()` is satisfied by any of the sixteen internal roles. It is the
coarse gate and deliberately not the only one — sixteen roles wide is not an
authorisation. Each handler names the permission it needs.

**A permission is always checked at a scope.** `RolesGuard` calls
`RbacService.can(userId, permission, scopeId)` rather than deriving permissions
from `principal.roles`, because the derived answer would be scope-blind: a
Manager of one business would satisfy `permission.business.edit` on another
business's route. With no `scopeParam` declared the question is the
platform-wide one, which only a `scope_id NULL` grant answers — which is exactly
an internal role.

### 4. `scope_id NULL` means _every_ scope

`user_roles(user_id, role_id, scope_id NULL)` is the P13 prompt's shape. Reading
NULL as a wildcard is what makes the Super Admin reach every business and every
group with **no special case anywhere in the resolver** — the alternative is a
branch on a role name in the one place a permission system must not have one.

The unique index is `(user_id, role_id, scope_id) NULLS NOT DISTINCT`. Without
the modifier PostgreSQL treats two NULL scopes as different values, so an
internal role could be granted twice and a revocation would remove one row and
leave the other — the worst available failure for this table.

`scope_id` carries **no foreign key**: it points at `businesses`, `groups` or a
network depending on the role, and all three arrive in later prompts. What
constrains it is that making the grant requires a permission _at that scope_, so
a row naming a business that does not exist can only be written by somebody who
could have written it for a real one.

### 5. Roles are read per request, never stamped into a token

`Principal.roles` comes from `RbacService.rolesOf()` on every authenticated
request, cached in Redis for sixty seconds with a tombstone for the
overwhelming majority of accounts that hold nothing.

The alternative — a `roles` claim in the access token — would mean a revoked
role kept working until the token lapsed. That is the same argument
`access-token.service.ts` already makes for `status`, and the same number PDD §6
puts on the entitlement cache.

The lookup **fails closed**: a store that cannot be reached resolves to _no_
roles. That is the opposite of `RevocationCache`, which fails open, and the
asymmetry is the point — an unreachable revocation marker that refused every
request would turn a Redis blip into a total outage, whereas an unreachable role
store that _granted_ roles would hand out administrative power during exactly the
incident when nobody is watching.

### 6. Permission → feature-key gating is derived, and only where unambiguous

PDD §6 step 5 is `rbac.allows(ctx.roles, key)` and takes a `FeatureKey`;
permissions are written in a different vocabulary (`permission.group.edit`), and
nothing in the design documents maps one to the other. This is the same gap
`FLAG_KEYS.gates` closes for step 1, and it is closed the same way.

The rule adopted: **a feature key is role-gated only where its plan audience is
exclusively `business`**, because those are the capabilities exercised from a
dashboard by a named team member rather than by a person on their own account.
Ten keys qualify (`ads.campaigns`, `masonry.featured.buy`, `portfolio`, `raq`,
`reservations`, `kiosk`, `receptionist`, `menu_vision`, `licenses`,
`highlights`); every consumer- or organizer-reachable key is left ungated,
because JEIGER consumers hold no roles at all and a gate nobody can satisfy is a
capability nobody can use. A key nothing gates is allowed. **PRD §12 question 30**
records the residue.

### 7. Per-module access narrows a role and can never widen it

Feature map §38's "per-module access" is `user_roles.modules`, and each
business-scoped permission carries the dashboard section it is reached through.
An **empty** list means everything the role allows; a non-empty one keeps only
the permissions whose module is listed. The role always grants and the module
list only ever takes away, so a team member cannot be given something their role
does not carry by ticking a box.

### 8. Age eligibility denies with reason `geo`

`DENY_REASONS` is closed by PDD §6 (`flag | geo | mode | plan | role | quota`)
and step 2 is the only place an availability rule can act. An age restriction is
a pre-plan availability rule exactly like a country one: nothing the user can buy
or turn on changes the answer, which is precisely what the client renders `geo`
as — hide the control rather than offer an upgrade. Inventing a seventh reason
would change a contract the design document fixes and that P14's client SDK is
built against. **PRD §12 question 31** records it.

Step 2 is a **registry** (`GeoEligibilityRegistry`), the shape P11 gave step 3,
because two modules contribute: P13's rules engine and P15's geo availability.

### 9. `eligibility_rules` ships empty, denies win, and an unanswerable deny still denies

With no rows the engine answers eligible, so the migration that creates the table
changes nothing — which is what an availability _restriction_ table should do on
the day it is created.

Three semantics, each chosen in one direction on purpose:

- **`deny` wins**, and a `deny` rule whose dimension the caller cannot answer
  still denies. CLAUDE.md requires age gating "enforced server-side", and a gate
  anyone can pass by declining to say how old they are is not a gate. Until P18
  stores a birthdate every age rule therefore refuses — which is the honest
  reading, and the reason an administrator writing one today is writing a
  switch-off.
- **An `allow` rule turns its keys into an allow-list**, which is how "this
  feature exists in these launch markets only" is written without enumerating the
  ninety countries where it does not. An `allow` rule whose dimension the caller
  cannot answer does _not_ match — the reading ADR-015 takes for flag targeting.
- **A rule names several capabilities**, because "none of the dating features
  below eighteen" is one decision and eleven rows that can fall out of step with
  one another is not a good way to store one decision.

### 10. An impersonation is a real, revocable session — and cannot act as an administrator

`POST /admin/users/:id/impersonation` opens a `user_sessions` row stamped
`impersonated_by`, with **no refresh token**, and mints an access token carrying
`act` (RFC 8693's actor claim) and `imp` — `AUTH-7`'s "banner flag in JWT" by
name. Stopping it is `revokeFamily`, through the same Redis marker the
authentication guard already reads on every request.

A synthetic token nothing recorded could not be stopped, could not be listed
beside the account's other sessions, and could not be revoked when the operator
closed the tab, so "stop impersonating" would have been an act of faith.

Five refusals, each closing a real hole:

| Refusal                                                                      | Why                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A reason is mandatory (`security.impersonation_reason_min_length`, floor 10) | An audit row with no reason answers nothing six months later. This is the P13 acceptance criterion.                                                                                                                |
| An **internal-role holder may not be impersonated**                          | Otherwise "support impersonates a Super Admin" is a two-step escalation from the weakest internal role to the strongest, and the audit trail would name the Super Admin as the actor for everything that followed. |
| An operator may not impersonate themselves                                   | It changes nothing about what they can do and everything about whose name is on it.                                                                                                                                |
| An impersonated session may not start another                                | Chaining would make `act` a lie about which human is at the keyboard.                                                                                                                                              |
| `RolesGuard` refuses every gated route to an impersonated session            | Impersonation exists so support can _see_ what a user sees; letting it also act would turn it into a way to launder an admin action into somebody else's name.                                                     |

Stopping it is `DELETE /me/impersonation` and lives **outside** `@AdminOnly()`:
the caller holds a principal for the subject, who holds no internal role, so a
stop route on the admin controller would be refused by the very guard that makes
impersonation safe. What authorises it is the `imp` claim on the token being
used, and the only session id the caller can name is the one they are calling
with.

`security.impersonation_ttl_minutes = 15`, capped at two hours by its schema. It
is not the operator's to choose: an agent asked how long they need will always
answer "longer".

### 11. Enforcement is four verbs, and the pairs are not interchangeable

`unban` reverses a ban; `reinstate` lifts a suspension. Both end at `active`, and
keeping them apart is what makes an appeal reconstructable from `admin_audit` a
year later. A `ban` may follow a suspension directly — an investigation that
starts with one and ends with the other is the ordinary path, and forcing it back
through `active` would put a window in the middle where the account works again.

Feature map §38 gives banning to Trust & Safety and impersonation to Customer
Support, and the matrix keeps them apart. An account being deleted is refused
outright: `AUTH-6` owns that lifecycle and has its own restore path.

Suspending and banning **revoke every session**. A suspension that left a live
access token working for its remaining minutes would be a suspension that did not
take effect.

### 12. The user console lives in `identity`; the engine lives in `config`

The P13 prompt puts the RBAC engine in `modules/config`, which is right — it is
admin-owned reference data and `ConfigModule` is already `@Global()`. But
suspend, ban and search read and write `users`, and CLAUDE.md forbids a module
touching another module's tables. So `modules/identity/admin/*` owns the console
and `modules/config/rbac/*` owns the engine; the two meet at
`@RequiresPermission()` on the controller and at `RbacService`'s exported port,
never at a join.

`ConfigModule` imports `EntitlementModule` explicitly despite it being
`@Global()`, because `EligibilityHook` is a provider _of_ `ConfigModule` and
depends on it. Relying on globality would make the dependency a property of each
composition root's import order — and `notification-worker`, which loads
`ConfigModule` for `ConfigStore` alone, would fail to start with a resolution
error naming a module it has no reason to know about.

### 13. `user_roles` is erased through the registry, not through a cascade

`RbacDataRightsContributor` registers with `DataRightsRegistry` (`AUTH-6`). There
is no foreign key from `user_roles` to `users`, so nothing cascades and this
contributor is the _only_ thing that removes a person's grants — CLAUDE.md's
"a module absent from `api-worker.module.ts` is a module whose rows survive an
erasure, silently".

---

## Consequences

- Every `@AdminOnly()` route is now reachable by the right internal role and
  closed to every other, and `admin_audit.actor_id` carries a real operator on
  all four pre-existing consoles.
- `security.mfa_required_for_internal_roles` is wired up: an account holding any
  internal role is under a `required` 2FA policy, checked _before_ the consumer
  rule so an operator's consumer account does not inherit the looser one.
- P14's `can()` injects `RbacService.allows()` for step 5 and
  `GeoEligibilityRegistry.eligible()` for step 2; neither needs a change here.
- P19 adds the `businesses` table and, with it, the existence check the team
  routes cannot make today.
- P31's admin console renders `GET /admin/roles` as the §38 permission matrix and
  `GET /admin/users` as the support console.
- Adding an admin route now costs one decorator, and forgetting it fails the
  route sweep rather than shipping.

## References

- PRD `CFG-2`, `AUTH-7`; PRD §12 questions 30–32
- PDD §6 (`can()`), §5.2 (`admin_audit`), §15
- Feature map §1 (suspension, impersonation, eligibility), §10 (organizer roles), §38 (roles, support console, audit)
- `packages/contracts/src/rbac.ts`, `src/eligibility.ts`, `src/admin-users.ts`
- `apps/api/src/modules/config/rbac/`, `apps/api/src/modules/config/eligibility/`, `apps/api/src/modules/identity/admin/`
- `apps/api/test/admin-routes.e2e.test.ts` (the acceptance sweep)
