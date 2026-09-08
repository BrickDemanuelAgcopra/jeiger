/**
 * The two eligibility registries, as a module of their own — PDD §6 steps 2 and
 * 3 (`AUTH-5`, `AUTH-7`, `GEO-1`).
 *
 * Split out of `EntitlementModule` by P14, and the reason is worth stating
 * because the alternative fails at boot rather than at review.
 *
 * `EntitlementModule` became a `forRoot({ processors })` dynamic module, since
 * PDD §16 makes `api-worker` the deployable that drains the quota queue. But
 * `ConfigModule` imports it *statically* — `EligibilityHook`, a provider of that
 * module, registers `AUTH-7`'s country and age rules into
 * `GeoEligibilityRegistry` — and importing a class whose `@Module({})` is empty
 * provides nothing. `notification-worker` loads `ConfigModule` for `ConfigStore`
 * and nothing else, so the hook's dependency would have to come from a global
 * registration that process has no reason to make. That is not a missing
 * capability, it is a container that will not start, and
 * `composition-roots.test.ts` exists because exactly this bug shipped once
 * during P12.
 *
 * So the registries live here: `@Global()`, static, and depending on nothing.
 * A module that *contributes* a hook imports this one; `EntitlementModule`
 * imports and re-exports it for the resolver that *reads* them.
 *
 * Both registries hold in-process maps and no state that outlives the process,
 * which is what makes duplicating this module across three composition roots
 * harmless: each process registers the hooks that process instantiated, which is
 * exactly the set of contributors it has.
 */

import { Global, Module } from '@nestjs/common';

import { GeoEligibilityRegistry } from './geo/geo-eligibility.registry.js';
import { ModeEligibilityRegistry } from './mode/mode-eligibility.registry.js';

@Global()
@Module({
  providers: [GeoEligibilityRegistry, ModeEligibilityRegistry],
  exports: [GeoEligibilityRegistry, ModeEligibilityRegistry],
})
export class EligibilityRegistriesModule {}
