/**
 * The composition root of the `indexer` deployable (PDD §16, §11).
 *
 * `worker-entrypoint.ts` stood in for this role and said it would go when P21
 * gave the indexer something to do. This is that prompt: the change-data-capture
 * consumers that keep OpenSearch in step with PostgreSQL, the full reindex, and
 * the daily re-expansion of opening hours. All three are work that must not run
 * inside `api-core` — a rebuild walks every row of every indexed table — and
 * PDD §16 gives them an image for exactly that reason.
 *
 * `AppModule` minus everything a worker must not be, as `ApiWorkerModule` and
 * `NotificationWorkerModule` both are:
 *
 *  - **No `AppModule`, and therefore no global guards or throttler.**
 *    `NestFactory.createApplicationContext` binds no port, so the controllers
 *    the modules below register are instantiated and serve nothing.
 *  - **No `HealthModule`.** `infra/docker/images.json` gives this image no port;
 *    liveness for a stream consumer is its Redis connection, which P38's Helm
 *    chart watches through consumer-group lag.
 *  - **`InfraModule` in full.** This process reads PostgreSQL (the document
 *    sources), Redis (the event streams and the `indexer` queue) and OpenSearch
 *    (everything it writes). Cassandra it does not need, but `InfraModule` is
 *    all-or-nothing and the client opens no connection until something asks.
 *
 * ## Which modules are here, and why each one is
 *
 * `SearchModule.forRoot({ indexer: true })` is the reason the image exists: it
 * adds the CDC consumer, the reindex service, the BullMQ processor and its
 * schedule, and `BullModule.registerQueue`, which is what makes a `@Processor()`
 * an actual worker.
 *
 * **`BusinessModule` is here for the same reason `ProfileModule` is in
 * `api-worker`, and it is the one thing to check when adding a module to
 * `AppModule`.** The document-source registry is built from whatever *this
 * process* instantiated: a module that owns an indexable entity and is absent
 * from this list is a module whose rows are never indexed, silently — the
 * entity simply never appears in search, and nothing fails. P42, P43 and P65
 * register the `group`, `event` and `people` sources, so `GroupModule`,
 * `EventModule` and `DatingIndexModule` are in this list.
 *
 * It is imported with `processors: false`: `api-worker` drains
 * `product-stats`, and two processes draining one queue would be two workers
 * rolling up the same partition for no gain.
 *
 * `TaxonomyModule`, `GeoModule` and `ContentModule` are here because the
 * document builders reach all three through exported interfaces — categories
 * and the attribute catalogue, the ancestor path of a location, and the media
 * port. `ConfigModule` carries `ConfigStore`, which every one of them reads its
 * rules through, and `AnalyticsModule` is `@Global()` and travels with it.
 *
 * `EntitlementModule`, `FlagsModule`, `NotificationModule` and `IdentityModule`
 * are here because the modules above resolve services that reach them —
 * `ProfileModule` and `BusinessModule` both do — and because a `@Global()`
 * module absent from one root is the exact failure
 * `test/composition-roots.test.ts` was written for. All four are imported with
 * `processors: false`: this image drains one queue, and it is `indexer`.
 */

import { Module } from '@nestjs/common';

import { IndexerEnvModule } from './env/indexer-env.module.js';
import { InfraModule } from './infra/infra.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { TelemetryModule } from './telemetry/telemetry.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { BusinessModule } from './modules/business/business.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { ContentModule } from './modules/content/content.module.js';
import { EntitlementModule } from './modules/entitlement/entitlement.module.js';
import { FlagsModule } from './modules/flags/flags.module.js';
import { EventModule } from './modules/event/event.module.js';
import { DatingIndexModule } from './modules/dating/dating-index.module.js';
import { GeoModule } from './modules/geo/geo.module.js';
import { GroupModule } from './modules/group/group.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { TaxonomyModule } from './modules/taxonomy/taxonomy.module.js';

@Module({
  imports: [
    IndexerEnvModule,
    LoggingModule,
    TelemetryModule,
    InfraModule,
    EntitlementModule.forRoot({ processors: false }),
    ConfigModule,
    FlagsModule,
    AnalyticsModule,
    NotificationModule.forRoot({ processors: false }),
    IdentityModule.forRoot({ processors: false }),
    TaxonomyModule,
    GeoModule.forRoot({ processors: false }),
    ContentModule.forRoot({ processors: false }),
    ProfileModule,
    BusinessModule.forRoot({ processors: false }),
    /*
     * P42. Here for one provider — `GroupSearchContributor` — and the failure
     * it prevents is the same class as the erasure one: a module absent from
     * this root is a module whose rows are **never indexed**, silently, because
     * `SearchDocumentRegistry` is built from whatever the process instantiated.
     *
     * `TrustModule` is deliberately *not* in this root, which is why this
     * module injects `POLICY_SCAN` and `ModerationQueueRegistry` `@Optional()`:
     * an indexer that failed to boot for want of a policy scan it would never
     * run would be a dependency expressing nothing.
     */
    GroupModule,
    /*
     * P43. Here for `EventSearchContributor`, for the reason `GroupModule` is:
     * a module absent from this root is rows that are never indexed.
     */
    EventModule,
    /*
     * P65. Here for `PeopleSearchContributor`, the `people` source, and for
     * nothing else: the engine, the controllers and the block list live in
     * `DatingModule`, which this process has no `SocialModule` to satisfy.
     */
    DatingIndexModule,
    // Last, because everything above registers into the registry it owns.
    SearchModule.forRoot({ indexer: true }),
  ],
})
export class IndexerModule {}
