/**
 * Data licensing (TASK-106d · `MON-3`; ADR-165). See [README](README.md).
 *
 * What it needs from others arrives through `@Global()` providers —
 * `BusinessService` (the licensee exists), `FlagsService`, `ConfigStore`,
 * `AuditService` and `DataRightsRegistry` — so it imports only
 * `DataLicensingSourcesModule`, the `@Global()` registry owners contribute
 * their sources to.
 *
 * Composition roots: `app.module.ts` (routes, and the sources: a release is
 * made in the request that asks for it) and `api-worker.module.ts` (the
 * data-rights contributor, which must be where erasure runs). There is no
 * background work: an expired licence and a feed's period are settled when
 * they are next read.
 */

import { Module } from '@nestjs/common';

import { AdminDataLicensingController } from './admin-data-licensing.controller.js';
import { BusinessDataLicensingController } from './business-data-licensing.controller.js';
import { DataConsentService } from './data-consent.service.js';
import { DataLicencesService } from './data-licences.service.js';
import { DataLicensingDataRightsContributor } from './data-licensing-data-rights.contributor.js';
import { DataLicensingStore } from './data-licensing.store.js';
import { DataReleasesService } from './data-releases.service.js';
import { DataLicensingSourcesModule } from './dataset-sources.registry.js';
import { DatasetsService } from './datasets.service.js';
import { MeDataLicensingController } from './me-data-licensing.controller.js';

@Module({
  imports: [DataLicensingSourcesModule],
  controllers: [
    AdminDataLicensingController,
    BusinessDataLicensingController,
    MeDataLicensingController,
  ],
  providers: [
    DataLicensingStore,
    DatasetsService,
    DataLicencesService,
    DataReleasesService,
    DataConsentService,
    DataLicensingDataRightsContributor,
  ],
})
export class DataLicensingModule {}

/**
 * `api-worker`'s part: the store and the data-rights contributor, without the
 * routes — erasure must reach the consent answers and the download audit.
 */
@Module({ providers: [DataLicensingStore, DataLicensingDataRightsContributor] })
export class DataLicensingDataRightsModule {}
