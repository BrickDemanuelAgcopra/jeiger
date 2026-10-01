/**
 * `modules/analytics` — the platform event stream (`ANA-1`; PDD §4 `analytics`,
 * §5.1 `analytics_events`).
 *
 * **Opened by P21 with one slice**, the way P13 opened `modules/business` with
 * the business team and P19 filled it in: `SRCH-5` needs search analytics,
 * PDD §5.1 says they are `analytics_events` rows, and a module that wrote
 * another module's table would be the thing CLAUDE.md forbids. So the table and
 * its one writer land here, and P89 · TASK-089 builds the ingestion API, the
 * hourly and nightly rollups and the four dashboards over them.
 *
 * `@Global()` for the reason `ConfigModule`, `FlagsModule` and
 * `NotificationModule` are: from here on every module has something to count,
 * and the alternative is an import line per module expressing nothing.
 *
 * A producer reaches one service with one method, `record()`, and can reach
 * neither the keyspace, the partition key nor anything already written. The
 * readers P89 added answer per audience behind their own permissions
 * (`analytics.controller.ts`, `admin-analytics.controller.ts`).
 *
 * The worker half is `AnalyticsJobsModule`, imported by `api-worker` alone —
 * the `ContentJobsModule` arrangement rather than `forRoot({ processors })`.
 */

import { Global, Module } from '@nestjs/common';

import { ActiveUsersService } from './active-users.service.js';
import { AdminAnalyticsController } from './admin-analytics.controller.js';
import {
  AnalyticsIngestController,
  BusinessAnalyticsController,
  GroupAnalyticsController,
  NetworkAnalyticsController,
  OrganizationAnalyticsController,
} from './analytics.controller.js';
import { AnalyticsEventsService } from './analytics-events.service.js';
import { DatingFunnelRecorder } from './dating-funnel.recorder.js';
import { EventFunnelRecorder } from './event-funnel.recorder.js';
import { AnalyticsFactStore } from './facts/analytics-fact.store.js';
import { AnalyticsIngestService } from './ingest/analytics-ingest.service.js';
import { AnalyticsReadService } from './read/analytics-read.service.js';
import { NightlyRollupService } from './rollup/nightly-rollup.service.js';
import { AnalyticsParentSubjects } from './sources/parent-subjects.service.js';
import { StreamRollupService } from './rollup/stream-rollup.service.js';
import { AnalyticsSourceRegistry } from './sources/analytics-source.registry.js';

/*
 * P47 adds `EventFunnelRecorder` — PDD §17's Event funnel written to the counter
 * and to `analytics_events` in one call — because both `event` and `costshare`
 * produce steps and neither may own the other's metric. P75 adds
 * `DatingFunnelRecorder` for the same reason: `dating` and `trust` both produce
 * dating-funnel steps.
 *
 * P89 adds the rest (ADR-115): the ingestion route, `ActiveUsersService` (which
 * `JwtAuthGuard` touches), the source registry every owning module registers
 * with, the two rollups and the read models. The registry and the rollups are
 * exported because `AnalyticsJobsModule` — imported by `api-worker` alone —
 * injects them, and a `@Global()` module's providers are only visible outside
 * it when exported (P85c).
 */
@Global()
@Module({
  controllers: [
    AnalyticsIngestController,
    BusinessAnalyticsController,
    GroupAnalyticsController,
    NetworkAnalyticsController,
    OrganizationAnalyticsController,
    AdminAnalyticsController,
  ],
  providers: [
    AnalyticsEventsService,
    EventFunnelRecorder,
    DatingFunnelRecorder,
    ActiveUsersService,
    AnalyticsSourceRegistry,
    AnalyticsFactStore,
    // P101b: the organization facts derived from the businesses' before each write.
    AnalyticsParentSubjects,
    StreamRollupService,
    NightlyRollupService,
    AnalyticsReadService,
    AnalyticsIngestService,
  ],
  exports: [
    AnalyticsEventsService,
    EventFunnelRecorder,
    DatingFunnelRecorder,
    ActiveUsersService,
    AnalyticsSourceRegistry,
    StreamRollupService,
    NightlyRollupService,
  ],
})
export class AnalyticsModule {}
