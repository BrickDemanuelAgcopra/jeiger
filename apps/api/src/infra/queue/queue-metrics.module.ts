/**
 * Turns the BullMQ exporter on, for the one deployable that should run it.
 *
 * ## Why this is a separate module and not an option on `QueueModule`
 *
 * `QueueModule` is `@Global()` and static, imported through `InfraModule` by all
 * four composition roots. Giving it a `forRoot({ metrics })` would mean
 * threading an option through `InfraModule` as well — and `InfraModule`'s whole
 * value is that it is one import with no arguments. A module that only holds a
 * provider costs a file; a `forRoot` on the data layer costs every test that
 * builds it.
 *
 * ## Who imports it
 *
 * `api-worker.module.ts`, and nothing else. `QueueMetrics` reports on the
 * *queues*, so the numbers are identical in every process that asks — and
 * `api-core` at three replicas asking 21 queues for their depth every 30 seconds
 * is 1,890 Redis round trips a minute to learn what one process already knows.
 *
 * `api-worker` rather than `notification-worker` or `indexer` because it is the
 * one that drains most of the queues and is always deployed; the others could be
 * scaled to nothing without the platform losing its queue dashboard.
 *
 * It still needs nothing from here injected anywhere: the class registers its own
 * batch callback in `onModuleInit`, so importing the module *is* the wiring.
 */

import { Module } from '@nestjs/common';

import { QueueMetrics } from './queue-metrics.js';

@Module({
  providers: [QueueMetrics],
  exports: [QueueMetrics],
})
export class QueueMetricsModule {}
