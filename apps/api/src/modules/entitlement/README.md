# `entitlement` module

**PRD areas:** `PLAN-*` · **Implemented by:** P11 · TASK-011 (the `mode` step), P13 · TASK-013 (the `geo` step), P14 · TASK-014 (the rest) · **Source of truth:** PDD §4, §6 · **Decisions:** [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md), [ADR-020](../../../../../docs/adr/ADR-020-rbac-and-impersonation.md)

Plan builder, entitlement matrix, quotas, weekly reset, the `can()` resolver.

## Status: two pieces, and both are registries

**P14 · TASK-014 owns this module.** What has shipped so far is
`GeoEligibilityRegistry` (P13, step 2) and `ModeEligibilityRegistry` (P11,
step 3) of the PDD §6 pipeline:

```ts
if (!flags.isOn(key, ctx))                     return deny('flag');
if (!geo.eligible(key, ctx.country, ctx.city)) return deny('geo');    // ← P13
if (!mode.eligible(key, ctx))                  return deny('mode');   // ← P11
const ent = await entitlements.resolve(ctx.userId, key);
if (!ent.granted)                              return deny('plan', ent.upgradePath);
if (!rbac.allows(ctx.roles, key))              return deny('role');
if (!(await quotas.consume(...)))              return deny('quota', ent.resetsAt);
```

Both arrived early for the same reason. `AUTH-5`'s Date Mode and `AUTH-7`'s
country and age rules had to register somewhere, and the only alternative was for
`can()` to import `profile` and `config` — and later `geo`, and later still
whatever else contributes. That is the dependency direction CLAUDE.md's module
rule exists to prevent: a resolver that imported every contributing module would
import half the application.

Step 2 carries **age** as well as country, even though it is called `geo`.
`DENY_REASONS` is closed by PDD §6, and an age restriction is a pre-plan
availability rule exactly like a country one — nothing the user can buy or turn
on changes the answer, which is what the client renders `geo` as. See PRD §12
question 31 and ADR-020 §8.

## Why a registry and not a service

PDD §6 gives two examples of what "mode" means in one breath — _"Date Mode on?
category venue-capable?"_ — and they belong to two different modules. A single
service would mean the second contributor changing the first.

```ts
// In a contributing module's own onModuleInit:
modes.register({ mode: 'dating', gates: DATE_MODE_GATED_KEYS, eligible });
geo.register({ name: 'eligibility_rules', eligible });   // no `gates`: every key

// In P14's can():
if (!(await geo.eligible(featureKey, ctx)).eligible) return deny('geo');
if (!(await modes.eligible(featureKey, ctx)).eligible) return deny('mode');
```

A `geo` hook may omit `gates` and claim **every** key, which the mode registry
does not allow. A rules engine whose rows name their own capabilities cannot
enumerate them at boot, and making it try would mean a jurisdictional
restriction written at noon did not apply until the next deploy.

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
