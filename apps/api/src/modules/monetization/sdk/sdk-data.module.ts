/**
 * SDK licensing's store and its `AUTH-6` contributor — imported by `SdkModule`
 * (`api-core`) and `SdkJobsModule` (`api-worker`), so an erasure run in either
 * process reaches these tables. A static module: importing it twice in one
 * root yields one instance (the `PublicApiDataModule` shape).
 */

import { Module } from '@nestjs/common';

import { SdkBillingStore } from './billing/sdk-billing.store.js';
import { SdkDataRightsContributor } from './sdk-data-rights.contributor.js';
import { SdkStore } from './sdk.store.js';

/*
 * TASK-107d: `SdkBillingStore` is here too, so erasure in either process
 * detaches a payer or a declarant from the bills.
 */
@Module({
  providers: [SdkStore, SdkBillingStore, SdkDataRightsContributor],
  exports: [SdkStore, SdkBillingStore],
})
export class SdkDataModule {}
