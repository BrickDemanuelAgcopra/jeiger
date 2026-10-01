/**
 * Organizer broadcasts (P88a · `NOT-1`, `SOC-4`; ADR-112) — the routes, the
 * service and the store.
 *
 * Its own module rather than more providers on `NotificationModule` for the
 * reason the deployables differ: `NotificationModule` is in every process,
 * `notification-worker` included, and that process has no `ProfileModule` for
 * `PROFILE_NAMES` and no business answering campaign reads. So this is
 * imported by `AppModule` (the routes) and `ApiWorkerModule` (the fan-out's
 * service, and the data-rights registration the erasure sweep needs); the
 * worker itself is `BroadcastJobsModule`, imported by `api-worker` alone.
 *
 * `@Global()` for one export, `BroadcastService`, so `BroadcastJobsModule`
 * injects it without importing this module a second time (P64: a dynamic
 * module keyed twice registers its contributor twice). Everything it injects
 * is an export of a `@Global()` module: the registry and `NotificationsService`
 * (`NotificationModule`), `ConfigStore`, `FlagsService`, `QueueService`,
 * `DataRightsRegistry`, and `PROFILE_NAMES` (`ProfileModule`, `@Optional()`).
 */

import { Global, Module } from '@nestjs/common';

import { BroadcastDataRightsContributor } from './broadcast-data-rights.contributor.js';
import { BroadcastService } from './broadcast.service.js';
import { BroadcastStore } from './broadcast.store.js';
import { BroadcastsController, MyBroadcastsController } from './broadcasts.controller.js';
import { AdminSegmentsController } from './segments/admin-segments.controller.js';
import { SegmentService } from './segments/segment.service.js';
import { SegmentStore } from './segments/segment.store.js';
import { SegmentsController } from './segments/segments.controller.js';

@Global()
@Module({
  // P100e: saved segments, the audience of a campaign (ADR-140). Their rule
  // resolvers are registered by the modules that own the rows, into
  // `SegmentRuleRegistry` (`NotificationModule`).
  controllers: [
    BroadcastsController,
    MyBroadcastsController,
    SegmentsController,
    AdminSegmentsController,
  ],
  providers: [
    BroadcastStore,
    BroadcastService,
    SegmentStore,
    SegmentService,
    BroadcastDataRightsContributor,
  ],
  exports: [BroadcastService],
})
export class BroadcastModule {}
