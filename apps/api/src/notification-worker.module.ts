/**
 * The composition root of the `notification-worker` deployable (PDD §16).
 *
 * `AppModule` minus everything a worker must not be. Three deliberate absences:
 *
 *  - **No `AppModule`, and therefore no controllers or global guards.** A worker
 *    pod must not serve the API's routes; `NestFactory.createApplicationContext`
 *    below never binds a port, so there is nothing to serve them on either.
 *  - **No `InfraModule`.** It imports `OpenSearchModule` and `StorageModule`,
 *    and `workerEnvSchema` declares neither store's variables — a notification
 *    worker indexes nothing. The four store modules this process *does* need are
 *    imported individually; each is `@Global()`, so everything downstream still
 *    gets its repository, keyspace client and publisher by injection.
 *  - **No `HealthModule`.** `infra/docker/images.json` gives this image no port
 *    and `api.Dockerfile` sets `HEALTHCHECK NONE`: there is nothing to probe
 *    over HTTP, and a probe that always passes is worse than none. Liveness for
 *    a queue worker is BullMQ's own connection, which P38's Helm chart watches
 *    through queue depth.
 *
 * What it *does* have is the same `NotificationModule` `api-core` has — the same
 * services, the same adapters, the same rendering — plus the processors.
 * The pipeline is one implementation; this module is the only place that says
 * "and run it here".
 */

import { Module } from '@nestjs/common';

import { WorkerEnvModule } from './env/worker-env.module.js';
import { CassandraModule } from './infra/cassandra/cassandra.module.js';
import { DataRightsModule } from './infra/data-rights/data-rights.module.js';
import { StagingSeedModule } from './infra/staging-seed/staging-seed.module.js';
import { DatabaseModule } from './infra/database/database.module.js';
import { EventBusModule } from './infra/event-bus/event-bus.module.js';
import { QueueModule } from './infra/queue/queue.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { TelemetryModule } from './telemetry/telemetry.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';

@Module({
  imports: [
    WorkerEnvModule,
    LoggingModule,
    TelemetryModule,
    // RedisModule first, because QueueModule and EventBusModule each take one of
    // its three connections. Nest resolves by dependency rather than by array
    // order, so this is documentation of a constraint, as in `InfraModule`.
    RedisModule,
    DatabaseModule,
    CassandraModule,
    QueueModule,
    EventBusModule,
    // `AUTH-6`. `NotificationModule` registers a data-rights contributor in its
    // own `onModuleInit`, so every process that instantiates the module needs
    // the registry — including this one, which never runs an erasure. Leaving it
    // out is not a missing capability, it is a container that will not start.
    DataRightsModule,
    // P41 · TASK-041a, and the same sentence one line up: `ConfigModule`
    // registers two `StagingSeedRegistry` contributors in their own
    // `onModuleInit`, so every process that instantiates it needs the registry —
    // including this one, which never seeds anything. `composition-roots.test.ts`
    // is what caught the omission, which is exactly what that test is for.
    StagingSeedModule,
    // `ConfigStore` — the worker reads `notification.*`, `site.name` and the
    // provider order through it — and `AuditService`, which nothing here writes
    // but which comes with the module.
    ConfigModule,
    // `processors: true` is what makes this process a worker rather than a
    // second copy of the API's service layer: it adds the five `@Processor()`
    // classes *and* the `BullModule.registerQueue` whose core module supplies
    // the explorer that turns them into running BullMQ workers.
    NotificationModule.forRoot({ processors: true }),
  ],
})
export class NotificationWorkerModule {}
