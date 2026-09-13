/**
 * The data layer (PDD §3, §5.1; ADR-001..005).
 *
 * One import for `AppModule`, and the place the ordering constraint between
 * these modules is written down: `RedisModule` first, because `QueueModule`,
 * `EventBusModule` and `IdempotencyModule` all take one of its three
 * connections. Nest resolves providers by dependency rather than by array
 * order, so this is documentation of intent — but a reader changing the list
 * should know the constraint exists.
 *
 * Every store module is `@Global()`, so a domain module in P07 onward gets a
 * repository, a keyspace client or the event publisher by constructor
 * injection without importing anything.
 *
 * `DataRightsModule` is the one member that opens nothing: it holds the
 * `AUTH-6` registry, which is a map of "which module erases and exports what"
 * rather than a store client. It lives here because both halves of that
 * fan-out — the identity jobs that run it and every module that contributes to
 * it — depend on `infra` already, which is the same argument `EventBusModule`
 * makes.
 *
 * `StagingSeedModule` is its sibling and opens nothing either: it holds the
 * P41 registry of "which module seeds what in staging", for the same reason —
 * the script that runs the fan-out and every module that contributes to it both
 * already depend on `infra`. It is present in every deployable and costs a
 * `Map`, which is the price of the contributors being registered by the same
 * module graph that serves traffic rather than by a list assembled for the seed.
 *
 * **Boot does not depend on any store being reachable.** Each service attempts
 * its connection at bootstrap, logs a failure and carries on; `/health/ready`
 * is what keeps traffic away until the stores answer. A pod that crash-loops on
 * a database blip turns a thirty-second outage into a rolling restart of every
 * replica, and Kubernetes already has the right tool for "not yet".
 */

import { Module } from '@nestjs/common';

import { CassandraModule } from './cassandra/cassandra.module.js';
import { DataRightsModule } from './data-rights/data-rights.module.js';
import { DatabaseModule } from './database/database.module.js';
import { EventBusModule } from './event-bus/event-bus.module.js';
import { IdempotencyModule } from './idempotency/idempotency.module.js';
import { OpenSearchModule } from './opensearch/opensearch.module.js';
import { QueueModule } from './queue/queue.module.js';
import { RedisModule } from './redis/redis.module.js';
import { StagingSeedModule } from './staging-seed/staging-seed.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    RedisModule,
    DatabaseModule,
    CassandraModule,
    OpenSearchModule,
    StorageModule,
    QueueModule,
    EventBusModule,
    DataRightsModule,
    StagingSeedModule,
    IdempotencyModule,
  ],
  exports: [
    RedisModule,
    DatabaseModule,
    CassandraModule,
    OpenSearchModule,
    StorageModule,
    QueueModule,
    EventBusModule,
    DataRightsModule,
    StagingSeedModule,
  ],
})
export class InfraModule {}
