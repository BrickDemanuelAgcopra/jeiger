/**
 * `modules/entitlement` — the PDD §6 pipeline's home (`PLAN-1`, `PLAN-2`).
 *
 * **Opened by P11 with one piece of it.** P14 · TASK-014 owns this module: the
 * plan builder, the entitlement matrix, quotas, the `can()` resolver and
 * `@Requires()`. What ships here is step 3 alone — `ModeEligibilityRegistry` —
 * because `AUTH-5`'s Date Mode has to register a hook somewhere, and the only
 * alternative would be for `can()` to import `profile` (and later `business`,
 * and later still whatever else contributes a mode), which is the dependency
 * direction CLAUDE.md's module rule exists to prevent.
 *
 * `@Global()` for the reason `ConfigModule` and `FlagsModule` are: every module
 * that contributes a mode hook or asks a `can()` question would otherwise import
 * it, and the list is eventually all of them.
 *
 * It exports the registry and nothing else. A module can add a hook and ask the
 * question; it cannot enumerate other modules' hooks or reach a plan row.
 */

import { Global, Module } from '@nestjs/common';

import { ModeEligibilityRegistry } from './mode/mode-eligibility.registry.js';

@Global()
@Module({
  providers: [ModeEligibilityRegistry],
  exports: [ModeEligibilityRegistry],
})
export class EntitlementModule {}
