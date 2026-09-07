/**
 * `DataRightsRegistry`, `@Global()` so both halves can reach it.
 *
 * A module that holds data about a person injects it and registers a
 * contributor; the identity module's erasure and export jobs inject it and fan
 * out. Like every other infra module, neither of them imports anything to do so.
 *
 * It opens no connection and reads no environment, so it is also the one infra
 * module a worker can take without consequence — which matters, because
 * `api-worker` is where both jobs actually run.
 */

import { Global, Module } from '@nestjs/common';

import { DataRightsRegistry } from './data-rights.registry.js';

@Global()
@Module({
  providers: [DataRightsRegistry],
  exports: [DataRightsRegistry],
})
export class DataRightsModule {}
