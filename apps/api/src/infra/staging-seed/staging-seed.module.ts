/**
 * `StagingSeedRegistry`, `@Global()` so both halves can reach it.
 *
 * P41 · TASK-041a.
 *
 * A module that owns seedable staging data injects it and registers a
 * contributor; `scripts/seed-staging.ts` injects it and runs them. Neither
 * imports anything to do so, exactly as with `DataRightsModule`.
 *
 * It opens no connection and reads no environment. The registry is therefore
 * present in every deployable that imports `AppModule`, and costs a `Map` —
 * which is the price of the contributors being registered by the *same* module
 * graph that serves traffic. The alternative, a graph assembled specially for
 * the seed, is the shape that produced the data-rights registry's one real
 * defect: a module absent from that list is data that silently never arrives.
 */

import { Global, Module } from '@nestjs/common';

import { StagingSeedRegistry } from './staging-seed.registry.js';

@Global()
@Module({
  providers: [StagingSeedRegistry],
  exports: [StagingSeedRegistry],
})
export class StagingSeedModule {}
