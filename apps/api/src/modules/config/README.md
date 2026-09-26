# `config` module

**PRD areas:** `CFG-1`, `CFG-2`, and `AUTH-7`'s eligibility half · **Implemented by:** P07 · TASK-007 and
P13 · TASK-013 · **Source of truth:** PDD §4, §5.2, §6, §21 · Feature map §1, §10, §38 ·
`docs/adr/ADR-014-central-settings.md`, `docs/adr/ADR-020-rbac-and-impersonation.md`

Every product rule in JEIGER is read through here, every admin action in JEIGER is recorded here, and every
role anybody holds is resolved here.

## What it owns

| File                                | Role                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `entities/config-setting.entity.ts` | `config(key, scope, value_json, updated_by, updated_at)`, primary key `(key, scope)`                   |
| `entities/admin-audit.entity.ts`    | `admin_audit(id, actor_id, action, entity_type, entity_id, before_json, after_json, at)` — append-only |
| `config-store.service.ts`           | `ConfigStore.get/set/remove` — scope resolution, Redis cache, invalidation                             |
| `config-cache.ts`                   | cache key naming and entry encoding (pure)                                                             |
| `audit.service.ts`                  | `AuditService.record()` — **the** way an admin action reaches `admin_audit`                            |
| `admin-config.controller.ts`        | `/api/v1/admin/config` — list, read, set, remove                                                       |
| `seed/config-defaults.ts`           | the catalogue's defaults as rows; called by the migration _and_ `db:seed`                              |
| `rbac/entities/*.entity.ts`         | `roles`, `permissions`, `role_permissions`, `user_roles` — the P13 prompt's own shapes                 |
| `rbac/rbac.service.ts`              | `rolesOf`, `grantsOf`, `can`, `allows`, `grant`, `revoke` — the only way in                            |
| `rbac/rbac-cache.ts`                | role-cache key naming and entry encoding (pure)                                                        |
| `rbac/roles.guard.ts`               | `RolesGuard`, `@AdminOnly()`, `@Roles()`, `@RequiresPermission()`                                      |
| `rbac/admin-roles.controller.ts`    | `/api/v1/admin/roles` and `/admin/users/:id/roles` — the matrix, and grants                            |
| `rbac/seed/rbac-defaults.ts`        | the catalogue as rows; an **upsert**, unlike the other two seeders                                     |
| `eligibility/*`                     | `eligibility_rules` and its `can()` step-2 hook (`AUTH-7`)                                             |

The **catalogue** — which keys exist, what shape each value takes, its default and where that default came
from — is not here. It lives in `packages/contracts/src/config-keys.ts` and `config-scope.ts`, because
`apps/web`, `apps/admin` and `apps/mobile` validate the same values.

## Reading a value

```ts
// `@Global()`: inject `ConfigStore`, import nothing.
const bestOf = await this.config.get('rps.best_of', { region: user.country, planId: plan.id });
```

`get` is typed per key through `ConfigValueOf`, so `rps.best_of` is a `number` and an uncatalogued key is a
compile error. Resolution is **brand > plan > region > global**, then the catalogued default. A key in
`CONFIG_KEYS_WITHOUT_DEFAULT` with no stored row throws `ConfigValueUnavailableError` rather than inventing
a value — see ADR-014 §2 for why those nine keys have no default.

Never read the `config` table directly from another module (CLAUDE.md, Backend). The same holds for
`roles`, `role_permissions`, `user_roles` and `eligibility_rules`: a module able to read the matrix would
eventually branch on a role name inside itself, which is the same prohibition CLAUDE.md states for plan
names. The exported surface answers yes or no.

## Asking whether somebody may act

```ts
// `@Global()`: inject `RbacService`, import nothing.
if (!(await this.rbac.can(userId, 'permission.team.manage', businessId)))
  throw new ForbiddenException();
```

On a route, declare it instead — `RolesGuard` asks the same question:

```ts
@AdminOnly()                                       // any of the sixteen internal roles
@RequiresPermission('permission.config.edit')      // …and this permission, platform-wide
@RequiresPermission('permission.team.manage', { scopeParam: 'businessId' })  // …on that subject
```

**A permission is always checked at a scope.** With no `scopeParam` the question is the platform-wide one,
which only a `scope_id NULL` grant answers — which is exactly an internal role. Deriving permissions from
`principal.roles` instead would be scope-blind, so a Manager of one business would satisfy
`permission.business.edit` on another business's route.

The **catalogue** — which roles and permissions exist, what each grants, and which are `mutating` — lives in
`packages/contracts/src/rbac.ts`. The tables are seeded from it and `/admin/roles` offers no write: an
auditor with `psql` and no TypeScript has to be able to read the same matrix the code enforces.

## Writing an audit row

Every admin mutation in every later prompt calls this, and passes its transaction's manager so the change
and its record commit together:

```ts
await this.dataSource.transaction(async (manager) => {
  await manager.update(FeatureFlag, { key }, { state });
  await this.audit.record(
    { actorId, action: 'flag.update', entityType: 'feature_flag', entityId: key, before, after },
    manager,
  );
});
```

`admin_audit` is append-only, enforced by database triggers on `UPDATE`, `DELETE` **and** `TRUNCATE`. There
is no update or delete path in this module, and adding one would fail at the database.

## Known and deferred

- **No `@Requires()`.** PDD §6's `can()` pipeline gates _user entitlements_ and arrives in P14. Admin routes
  are RBAC-gated instead; a `@Requires` with no resolver behind it would read as enforcement while enforcing
  nothing.
- **The role matrix is read-only over HTTP.** §38 asks for a permission matrix, not for an administrator
  able to give the Read-only Auditor a mutation at three in the morning. What an administrator changes is
  who holds a role, and that is what `admin_audit` records.
- **`user_roles.scope_id` has no foreign key.** It points at `businesses` (P19), `groups` (P42) or a network
  (P100) depending on the role's scope. What constrains it is that making the grant needs a permission at
  that scope.
- **Age eligibility denies until P18.** `eligibility_rules` may state an age band, and the context cannot
  answer one until the profile stores a birthdate — so an age rule written today refuses everybody, which is
  the fail-closed reading (ADR-020 §9).
- **`throttle.buckets` and `security.*` are catalogued but not yet read.** P04's throttler still uses
  `THROTTLE_BUCKETS` directly. ADR-014 §3 requires the consuming prompt to clamp the configured value
  against the code constant so a row can only tighten a control.

## Integrations — the provider registry (P91c · `INT-1`, ADR-120)

- **`integrations/`** holds the editable half of every catalogued provider (`INTEGRATION_PROVIDERS` in
  contracts): `enabled`, a failover `priority`, a per-minute ceiling, AI failover models, and — only where
  the secret source is `vault` — a credential sealed through identity's `CREDENTIAL_VAULT`. No row is
  seeded; a missing row is enabled with no priority, which is how every subsystem behaved before.
- **`IntegrationRegistry`** (`@Global()`, via `IntegrationRegistryModule`, imported by `ConfigModule` so every
  root has it) answers `order(kind, primaries)`, `isEnabled`, `settingsOf`, `acquire` (fails **open**) and
  `recordError` (a code, never a message; never throws). The email, geocoder, AI and CAPTCHA registries
  inject it as `@Inject(IntegrationRegistry) … IntegrationGate`; tests use `test/support/integration-gate.ts`.
- **Failover is opt-in**: the subsystem's own choice stays the primary; only providers given a priority are
  appended. CAPTCHA never fails over; AI never fails `embed` over and needs a model per capability.
- **`/admin/integrations/{providers,errors}`** (`IntegrationsAdminModule`, `api-core` only): reads
  `permission.api.read`, writes `permission.api.manage`, audited without the credential. Never read
  `integration_providers` or `integration_errors` from another module.
