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
 * **Boot does not depend on any store being reachable.** Each service attempts
 * its connection at bootstrap, logs a failure and carries on; `/health/ready`
 * is what keeps traffic away until the stores answer. A pod that crash-loops on
 * a database blip turns a thirty-second outage into a rolling restart of every
 * replica, and Kubernetes already has the right tool for "not yet".
 */

import { Module } from '@nestjs/common';

import { CassandraModule } from './cassandra/cassandra.module.js';
import { DatabaseModule } from './database/database.module.js';
import { EventBusModule } from './event-bus/event-bus.module.js';
import { IdempotencyModule } from './idempotency/idempotency.module.js';
import { OpenSearchModule } from './opensearch/opensearch.module.js';
import { QueueModule } from './queue/queue.module.js';
import { RedisModule } from './redis/redis.module.js';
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
  ],
})
export class InfraModule {}
