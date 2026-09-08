# `entitlement` module

**PRD areas:** `PLAN-1`, `PLAN-2` · **Implemented by:** P11 · TASK-011 (the `mode` registry), P13 · TASK-013 (the `geo` registry), P14 · TASK-014 (the rest) · **Source of truth:** PRD §5.3, PDD §4, §5.2, §6 · **Decisions:** [ADR-021](../../../../../docs/adr/ADR-021-entitlements-and-quotas.md), [ADR-020](../../../../../docs/adr/ADR-020-rbac-and-impersonation.md), [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md)

The plan builder, the entitlement matrix, quotas, and the one resolver every
gated action in JEIGER runs through.

## The pipeline

PRD §5.3 calls it the universal design rule; PDD §6 writes it out. Five of the
six steps live in other modules, so what this one owns is **the order**:

```ts
if (!(await flags.allowsFeature(key, ctx)))        return deny('flag');   // P08
if (!(await geo.eligible(key, ctx)).eligible)      return deny('geo');    // P13 registry
if (!(await modes.eligible(key, ctx)).eligible)    return deny('mode');   // P11 registry
const ent = await matrix.resolveKey(user, aud, key);
if (!ent.granted)                                  return deny('plan', ent.upgradePath);
if (!rbac.allows(ctx.roles, key))                  return deny('role');   // P13
if (!(await quotas.consume(...)).allowed)          return deny('quota', outcome.resetsAt);
return allow(ent);
```

The order is a contract, not an implementation detail, and
`test/modules/entitlement/entitlement-resolver.test.ts` asserts it as one: each
step is made to fail together with every step below it, and the earlier reason
must win _and_ no later step may be consulted. That last part is what makes step
6's position load-bearing — it is the only step with a side effect, and a
request an earlier step was going to refuse must not have spent an allowance on
the way to being refused.

## How to use it

```ts
// A mutating endpoint. CLAUDE.md makes this mandatory, not optional.
@Post('date')
@Requires('event.create.date')
create(@Entitlement() decision: Decision) { … }
```

`@Requires()` attaches a guard **and** an interceptor, and both matter: the
guard consumes before the handler runs (or two concurrent requests both see the
last SuperSwipe), so the interceptor has to hand the allowance back when the
handler throws. A refusal is a 403 carrying `details: {reason, upgradePath?,
resetsAt?}`.

```ts
// A client deciding what to render.
GET /api/v1/me/can?keys=event.create.date&keys=gift.send
```

Same resolver, `consume: false`. `createEntitlementClient` in
`@jeiger/contracts` calls it, batches a render pass into one request, and
reduces a `Decision` to `allow | upgrade | hide`.

## What it exports, and what it deliberately does not

`EntitlementResolver`, `QuotaService`, the two registries, and the guard and
interceptor `@Requires()` needs. **Not** `EntitlementMatrixService`, `PlanService`
or any repository: a module that could see _which plan_ somebody holds would end
up branching on a plan name, which PRD §5.3 and CLAUDE.md's absolute
prohibitions forbid in the same words.

`@Global()`, because every module from P15 onward carries `@Requires()`.

## Three things worth knowing before changing anything here

**The matrix ships empty.** Feature map §29 lists what the matrix must cover and
states no cell, no allowance and no price, so `entitlements` seeds zero rows and
those are administrator decisions written through `/admin/plans`. On a fresh
database every gated capability denies with reason `plan`. That is deliberate,
asserted by a test, and recorded as PRD §12 question 33 — it is not an oversight
to be quietly filled in.

**The period start is in the quota key.** `quota:v1:{user}:{key}:{periodStart}`,
so a period rolling over is a key that does not exist yet. Credit expiry is
therefore the _absence_ of carry-over rather than a job that has to run on time,
and both `quota` jobs are bookkeeping for the admin console rather than
correctness.

**Everything fails closed except two things.** A throw in any step denies. The
exceptions are the _cache_ (a failed read falls through to PostgreSQL, which
answers correctly) and `QuotaService.peek` (it only decides what a screen
renders, and the mutation behind the button re-runs the pipeline anyway).

## Layout

| Folder          | What it is                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `can/`          | The resolver, `@Requires()`, the guard, the interceptor, `GET /me/can`                                  |
| `matrix/`       | Step 4: the union of plans, its Redis cache, the `subscription.changed` listener, the upgrade-path rule |
| `quota/`        | Step 6: period boundaries, the Redis counter, the reset and reconciliation jobs                         |
| `plans/`        | The `PLAN-1` builder: `/admin/plans`, the seed                                                          |
| `geo/`, `mode/` | Steps 2 and 3, as registries other modules contribute hooks to                                          |
| `entities/`     | `plans`, `entitlements`, `user_subscriptions`, `quotas`                                                 |

## Why steps 2 and 3 are registries

PDD §6 gives two examples of what "mode" means in one breath — _"Date Mode on?
category venue-capable?"_ — and they belong to two different modules. A single
service would mean the second contributor changing the first.

```ts
// In a contributing module's own onModuleInit:
modes.register({ mode: 'dating', gates: DATE_MODE_GATED_KEYS, eligible });
geo.register({ name: 'eligibility_rules', eligible }); // no `gates`: every key
```

A `geo` hook may omit `gates` and claim **every** key, which the mode registry
does not allow: a rules engine whose rows name their own capabilities cannot
enumerate them at boot, and making it try would mean a jurisdictional
restriction written at noon did not apply until the next deploy.

Three semantics both registries share: a key no hook claims is **eligible**;
**every** claiming hook must pass (AND); and a hook that cannot answer
**denies**.

They live in `eligibility-registries.module.ts` rather than in
`entitlement.module.ts`, because this module is `forRoot({ processors })` and
`ConfigModule` — which registers the `AUTH-7` hook and is loaded by
`notification-worker` for `ConfigStore` alone — imports them statically.
Importing a dynamic module's bare class provides nothing, and the failure is a
container that will not start.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: module, controllers, services, DTOs, entities, seeds.
- Other modules reach this one through an exported **service interface** or a **domain event** on
  Redis Streams. They never import this module's repositories and never read `plans`,
  `entitlements`, `user_subscriptions` or `quotas`.
- Every mutating endpoint elsewhere carries `@Requires('<feature.key>')` (PDD §6).
- Product rules belong in the `config` table (PDD §21) and grants in `entitlements` — never as
  constants here.
