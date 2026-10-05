/**
 * The Certified Partner Program (TASK-106a · `MON-3`; ADR-162). See
 * [README](README.md).
 *
 * `@Global()` for one export: `CERTIFIED_BUSINESSES`, which `modules/business`'s
 * badge service injects `@Optional()` without importing this module (the
 * `SPONSORED_UNITS` arrangement, TASK-079). Imports `ServicesModule` for
 * `BUSINESS_LEADS` (a won lead's category), the public API's precedent — it is
 * static, so Nest returns its cached instance in every root.
 *
 * Composition roots: `app.module.ts` (routes) and `api-worker.module.ts` (the
 * data-rights contributor must be where erasure runs). The `service_lead.updated`
 * listener is `PartnersJobsModule`'s, imported by `api-worker` alone.
 *
 * TASK-106b · partner billing lives here too, so both roots hold it: the
 * dashboard's billing routes in `api-core`, and `partner.payment.updated`'s
 * listener in both (they join one consumer group, so each payment is handled
 * once, by whichever is up — and `settled` is idempotent if it were handled
 * twice). The billing run is `PartnersJobsModule`'s.
 */

import { Global, Module } from '@nestjs/common';

import { ServicesModule } from '../../services/services.module.js';
import { AdminCertifiedProgramsController } from './admin-certified-programs.controller.js';
import { AdminPartnerStatementsController } from './admin-partner-statements.controller.js';
import { PartnerBillingAccountService } from './billing/partner-billing-account.service.js';
import { PartnerBillingAnnouncer } from './billing/partner-billing.announcer.js';
import { PartnerBillingStore } from './billing/partner-billing.store.js';
import { PartnerPaymentListener } from './billing/partner-payment.listener.js';
import { PartnerStatementsService } from './billing/partner-statements.service.js';
import { BusinessCertificationsController } from './business-certifications.controller.js';
import { BusinessPartnerBillingController } from './business-partner-billing.controller.js';
import { CertifiedProgramsController } from './certified-programs.controller.js';
import { CertifiedProgramsService } from './certified-programs.service.js';
import { PartnersDataRightsContributor } from './partners-data-rights.contributor.js';
import { PartnersStore } from './partners.store.js';
import { CERTIFIED_BUSINESSES } from './partners.types.js';
import { ReferralJobsService } from './referral-jobs.service.js';

@Global()
@Module({
  imports: [ServicesModule],
  controllers: [
    AdminCertifiedProgramsController,
    AdminPartnerStatementsController,
    BusinessCertificationsController,
    BusinessPartnerBillingController,
    CertifiedProgramsController,
  ],
  providers: [
    PartnersStore,
    CertifiedProgramsService,
    ReferralJobsService,
    PartnersDataRightsContributor,
    { provide: CERTIFIED_BUSINESSES, useExisting: CertifiedProgramsService },
    PartnerBillingStore,
    PartnerBillingAnnouncer,
    PartnerStatementsService,
    PartnerBillingAccountService,
    PartnerPaymentListener,
  ],
  exports: [CERTIFIED_BUSINESSES, ReferralJobsService, PartnerStatementsService],
})
export class PartnersModule {}
