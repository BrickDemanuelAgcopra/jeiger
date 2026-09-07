# `config` module

**PRD areas:** `CFG-1`, and `CFG-2`'s audit half · **Implemented by:** P07 · TASK-007 ·
**Source of truth:** PDD §4, §5.2, §21 · Feature map §38 · `docs/adr/ADR-014-central-settings.md`

Every product rule in JEIGER is read through here, and every admin action in JEIGER is recorded here.

## What it owns

| File                                | Role                                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `entities/config-setting.entity.ts` | `config(key, scope, value_json, updated_by, updated_at)`, primary key `(key, scope)`                   |
| `entities/admin-audit.entity.ts`    | `admin_audit(id, actor_id, action, entity_type, entity_id, before_json, after_json, at)` — append-only |
| `config-store.service.ts`           | `ConfigStore.get/set/remove` — scope resolution, Redis cache, invalidation                             |
| `config-cache.ts`                   | cache key naming and entry encoding (pure)                                                             |
| `audit.service.ts`                  | `AuditService.record()` — **the** way an admin action reaches `admin_audit`                            |
| `admin-config.controller.ts`        | `/api/v1/admin/config` — list, read, set, remove                                                       |
| `guards/admin.guard.ts`             | `@AdminOnly()` — placeholder until P13's real `RolesGuard`                                             |
| `seed/config-defaults.ts`           | the catalogue's defaults as rows; called by the migration _and_ `db:seed`                              |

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

Never read the `config` table directly from another module (CLAUDE.md, Backend).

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

- **`AdminGuard` grants nothing.** Internal roles arrive in P13; until then every `@AdminOnly()` route
  answers 403, and it warns once at boot so that state is never invisible. `actorId()` in the controller
  returns `null` for the same reason and is the one line P13 changes.
- **No `@Requires()`.** PDD §6's `can()` pipeline gates _user entitlements_ and arrives in P14. Admin routes
  are RBAC-gated instead; a `@Requires` with no resolver behind it would read as enforcement while enforcing
  nothing.
- **`throttle.buckets` and `security.*` are catalogued but not yet read.** P04's throttler still uses
  `THROTTLE_BUCKETS` directly. ADR-014 §3 requires the consuming prompt to clamp the configured value
  against the code constant so a row can only tighten a control.
