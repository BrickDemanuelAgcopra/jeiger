/**
 * `modules/entitlement` — the PDD §6 pipeline's home (`PLAN-1`, `PLAN-2`).
 *
 * **Opened by P11 with one piece of it, and given a second by P13.** P14 ·
 * TASK-014 owns this module: the plan builder, the entitlement matrix, quotas,
 * the `can()` resolver and `@Requires()`. What ships here are two of the six
 * steps, and only their *registries*:
 *
 *  - step 2, `GeoEligibilityRegistry` (P13), which `AUTH-7`'s country and age
 *    rules register into and which P15's `geo` module will join;
 *  - step 3, `ModeEligibilityRegistry` (P11), which `AUTH-5`'s Date Mode
 *    registers into.
 *
 * Both exist early for the same reason: a hook has to have somewhere to
 * register, and the only alternative would be for `can()` to import `config`,
 * `profile`, `geo` and later `business` — the dependency direction CLAUDE.md's
 * module rule exists to prevent.
 *
 * `@Global()` for the reason `ConfigModule` and `FlagsModule` are: every module
 * that contributes a mode hook or asks a `can()` question would otherwise import
 * it, and the list is eventually all of them.
 *
 * It exports the two registries and nothing else. A module can add a hook and
 * ask the question; it cannot enumerate other modules' hooks or reach a plan
 * row.
 */

import { Global, Module } from '@nestjs/common';

import { GeoEligibilityRegistry } from './geo/geo-eligibility.registry.js';
import { ModeEligibilityRegistry } from './mode/mode-eligibility.registry.js';

@Global()
@Module({
  providers: [GeoEligibilityRegistry, ModeEligibilityRegistry],
  exports: [GeoEligibilityRegistry, ModeEligibilityRegistry],
})
export class EntitlementModule {}
