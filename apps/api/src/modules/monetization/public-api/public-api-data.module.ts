/**
 * The public API's store and its `AUTH-6` contributor — imported by
 * `PublicApiModule` (`api-core`) and `PublicApiJobsModule` (`api-worker`), so
 * an erasure run in either process reaches these tables. A static module:
 * importing it twice in one root yields one instance.
 */

import { Module } from '@nestjs/common';

import { ApiBillingStore } from './billing/api-billing.store.js';
import { PublicApiDataRightsContributor } from './public-api-data-rights.contributor.js';
import { PublicApiStore } from './public-api.store.js';

@Module({
  providers: [PublicApiStore, ApiBillingStore, PublicApiDataRightsContributor],
  exports: [PublicApiStore, ApiBillingStore],
})
export class PublicApiDataModule {}
