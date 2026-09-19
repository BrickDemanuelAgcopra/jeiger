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
 * It exports **one service with one method**, so a module can append an event
 * and can reach neither the keyspace, the partition key nor anything already
 * written. There is no reader here yet on purpose: "who searched for what" is a
 * question with an answer per audience, and P89 is where those answers and
 * their access rules get designed together.
 *
 * Not `forRoot({ processors })`: there is no queue and no worker half. The
 * rollup jobs P89 adds will need one, and that is P89's change to make.
 */

import { Global, Module } from '@nestjs/common';

import { AnalyticsEventsService } from './analytics-events.service.js';
import { DatingFunnelRecorder } from './dating-funnel.recorder.js';
import { EventFunnelRecorder } from './event-funnel.recorder.js';

/*
 * P47 adds `EventFunnelRecorder` — PDD §17's Event funnel written to the counter
 * and to `analytics_events` in one call — because both `event` and `costshare`
 * produce steps and neither may own the other's metric. P75 adds
 * `DatingFunnelRecorder` for the same reason: `dating` and `trust` both produce
 * dating-funnel steps.
 */
@Global()
@Module({
  providers: [AnalyticsEventsService, EventFunnelRecorder, DatingFunnelRecorder],
  exports: [AnalyticsEventsService, EventFunnelRecorder, DatingFunnelRecorder],
})
export class AnalyticsModule {}
