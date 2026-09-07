# `entitlement` module

**PRD areas:** `PLAN-*` · **Implemented by:** P11 · TASK-011 (the `mode` step), P14 · TASK-014 (the rest) · **Source of truth:** PDD §4, §6 · **Decisions:** [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md)

Plan builder, entitlement matrix, quotas, weekly reset, the `can()` resolver.

## Status: one piece, and it is step 3

**P14 · TASK-014 owns this module.** What P11 shipped is `ModeEligibilityRegistry`
alone — step 3 of the PDD §6 pipeline:

```ts
if (!flags.isOn(key, ctx))                     return deny('flag');
if (!geo.eligible(key, ctx.country, ctx.city)) return deny('geo');
if (!mode.eligible(key, ctx))                  return deny('mode');   // ← here
const ent = await entitlements.resolve(ctx.userId, key);
if (!ent.granted)                              return deny('plan', ent.upgradePath);
if (!rbac.allows(ctx.roles, key))              return deny('role');
if (!(await quotas.consume(...)))              return deny('quota', ent.resetsAt);
```

It arrived early because `AUTH-5`'s Date Mode had to register somewhere, and the
only alternative was for `can()` to import `profile` — and later `business`, and
later still whatever else contributes a mode. That is the dependency direction
CLAUDE.md's module rule exists to prevent: a resolver that imported every
contributing module would import half the application.

## Why a registry and not a service

PDD §6 gives two examples of what "mode" means in one breath — _"Date Mode on?
category venue-capable?"_ — and they belong to two different modules. A single
service would mean the second contributor changing the first.

```ts
// In a contributing module's own onModuleInit:
registry.register({ mode: 'dating', gates: DATE_MODE_GATED_KEYS, eligible });

// In P14's can():
const decision = await registry.eligible(featureKey, { userId });
if (!decision.eligible) return deny('mode');
```

Registration is a call rather than a decorator scan, so the wiring is visible in
the module that does it, and a module that is not loaded contributes nothing
rather than failing to resolve.

## Three semantics P14 depends on

- **A key no hook claims is eligible.** Most of the fifty-odd feature keys are
  governed by a plan alone; requiring every one to be claimed would mean entries
  whose only job is to say yes.
- **Every claiming hook must pass** — AND, the shape flag targeting uses across
  dimensions. It is the only reading under which adding a second restriction
  restricts something. Evaluation stops at the first refusal and names the mode
  that gave it, so `can()` can say what has to be turned on.
- **A hook that cannot answer denies.** Fail closed, the opposite of the
  notification throttle and the same as `FlagsService`, for the reason stated
  there: fail in the direction where a store outage does not become a product
  outage _unless_ the thing being protected is a capability that must not leak.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `entitlement.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
