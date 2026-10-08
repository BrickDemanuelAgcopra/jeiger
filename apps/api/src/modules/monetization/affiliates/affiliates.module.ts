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
 * the payout run, and the data-rights contributor, which must be where erasure
 * runs).
 *
 * `@Global()` for one export (TASK-106i): `ORDERING_PARTNERS`, which
 * `restaurant/ordering` injects `@Optional()` to find the integration partner
 * an ordering provider is (PRD §12 q882) — and, from TASK-107a, `BRAND_PARTNERS`,
 * which `brands/` asks whether a partner may operate a brand (ADR-011 §5), and
 * from TASK-107c `SDK_LICENSEES`, which `sdk/` asks whether a partner may hold
 * an SDK licence (ADR-172 §1).
 */

import { Global, Module } from '@nestjs/common';

import { AdminPartnersController } from './admin-partners.controller.js';
import { AffiliateClicksController } from './affiliate-clicks.controller.js';
import { AffiliateClicksService } from './affiliate-clicks.service.js';
import { AffiliateConversionsService } from './affiliate-conversions.service.js';
import { AffiliateLinksService } from './affiliate-links.service.js';
import { AffiliatePartnersService } from './affiliate-partners.service.js';
import { AffiliatePayoutsService } from './affiliate-payouts.service.js';
import { AffiliatePayoutsStore } from './affiliate-payouts.store.js';
import { AffiliatesDataRightsContributor } from './affiliates-data-rights.contributor.js';
import { AffiliatesStore } from './affiliates.store.js';
import { BRAND_PARTNERS } from './brand-partners.port.js';
import { BrandPartnersProvider } from './brand-partners.provider.js';
import { BusinessAffiliateController } from './business-affiliate.controller.js';
import { ORDERING_PARTNERS } from './ordering-partners.port.js';
import { OrderingPartnersProvider } from './ordering-partners.provider.js';
import { SDK_LICENSEES } from './sdk-licensees.port.js';
import { SdkLicenseesProvider } from './sdk-licensees.provider.js';

@Global()
@Module({
  controllers: [AdminPartnersController, AffiliateClicksController, BusinessAffiliateController],
  providers: [
    AffiliatesStore,
    AffiliatePartnersService,
    AffiliateLinksService,
    AffiliateClicksService,
    AffiliateConversionsService,
    AffiliatePayoutsStore,
    AffiliatePayoutsService,
    AffiliatesDataRightsContributor,
    { provide: ORDERING_PARTNERS, useClass: OrderingPartnersProvider },
    { provide: BRAND_PARTNERS, useClass: BrandPartnersProvider },
    { provide: SDK_LICENSEES, useClass: SdkLicenseesProvider },
  ],
  exports: [
    AffiliateConversionsService,
    AffiliatePayoutsService,
    ORDERING_PARTNERS,
    BRAND_PARTNERS,
    SDK_LICENSEES,
  ],
})
export class AffiliatesModule {}
