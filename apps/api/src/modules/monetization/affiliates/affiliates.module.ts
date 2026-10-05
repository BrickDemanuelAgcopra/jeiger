/**
 * The partner registry and affiliate attribution (TASK-106c · `MON-4`;
 * ADR-164). See [README](README.md).
 *
 * What it needs from others arrives through `@Global()` providers —
 * `BusinessService` and `ProductService` (a link's target), `GIFT_FACTS` (a
 * purchase), `FEE_ENGINE`, `RbacService`, `FlagsService`, `ConfigStore`,
 * `AuditService` and the `cache` Redis role — so it imports nothing. It
 * exports only what `AffiliatesJobsModule`'s listener drives.
 *
 * Composition roots: `app.module.ts` (routes) and, through
 * `AffiliatesJobsModule`, `api-worker.module.ts` (the `gift.updated` listener,
 * and the data-rights contributor, which must be where erasure runs).
 */

import { Module } from '@nestjs/common';

import { AdminPartnersController } from './admin-partners.controller.js';
import { AffiliateClicksController } from './affiliate-clicks.controller.js';
import { AffiliateClicksService } from './affiliate-clicks.service.js';
import { AffiliateConversionsService } from './affiliate-conversions.service.js';
import { AffiliateLinksService } from './affiliate-links.service.js';
import { AffiliatePartnersService } from './affiliate-partners.service.js';
import { AffiliatesDataRightsContributor } from './affiliates-data-rights.contributor.js';
import { AffiliatesStore } from './affiliates.store.js';
import { BusinessAffiliateController } from './business-affiliate.controller.js';

@Module({
  controllers: [AdminPartnersController, AffiliateClicksController, BusinessAffiliateController],
  providers: [
    AffiliatesStore,
    AffiliatePartnersService,
    AffiliateLinksService,
    AffiliateClicksService,
    AffiliateConversionsService,
    AffiliatesDataRightsContributor,
  ],
  exports: [AffiliateConversionsService],
})
export class AffiliatesModule {}
