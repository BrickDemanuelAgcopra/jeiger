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
 */

import { Global, Module } from '@nestjs/common';

import { ServicesModule } from '../../services/services.module.js';
import { AdminCertifiedProgramsController } from './admin-certified-programs.controller.js';
import { BusinessCertificationsController } from './business-certifications.controller.js';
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
    BusinessCertificationsController,
    CertifiedProgramsController,
  ],
  providers: [
    PartnersStore,
    CertifiedProgramsService,
    ReferralJobsService,
    PartnersDataRightsContributor,
    { provide: CERTIFIED_BUSINESSES, useExisting: CertifiedProgramsService },
  ],
  exports: [CERTIFIED_BUSINESSES, ReferralJobsService],
})
export class PartnersModule {}
