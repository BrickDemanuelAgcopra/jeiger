/**
 * `modules/trust` — reports, cases, enforcement, appeals, queues and the
 * support console (PDD §4 `trust`, `TS-1`, `TS-2`).
 *
 * **Opened by P25 with everything `TS-1` and `TS-2` name as P0.** `TS-3`'s
 * automated detection — spam, fake profiles, the Deception Detector, the
 * Private Detector — is P85 and is not stubbed here; the seam it will fill is
 * `PolicyScanService`, which today is rules-only for the reason
 * `rules-only.pass.ts` gives about media. `VER-1`'s selfie and ID
 * verification, which PDD §4 also files under this module, is P70's
 * `verification/` folder, and `GEO-3`'s location spoof check is its
 * `location/` folder (ADR-078).
 *
 * `@Global()`, and for one reason that matters and one that follows from it:
 * **`RESTRICTIONS`**. Feature map §31's "restrict messaging" and "freeze
 * payments" are not `FeatureKey`s and never will be, so `modules/social` and
 * (from P26) `modules/commerce` have to be able to ask a question without
 * importing this module. That is the `SOCIAL_GRAPH` argument exactly.
 *
 * Four things are exported and no more, and every one is a narrow port or a
 * registry — never a store and never a service:
 *
 * | Export | Asked by | Answers |
 * | --- | --- | --- |
 * | `RESTRICTIONS` | `social` (P25), `commerce` (P26) | is this account restricted from messaging / charging |
 * | `POLICY_SCAN` | `business` submissions, `group` approvals (P42) | what should a reviewer look harder at |
 * | `ModerationQueueRegistry` | the module that owns an approval queue | claims `business_submissions` and, later, `group_approvals` |
 * | `SupportConsoleRegistry` | any module with a §38 support panel | claims `account`, `devices`, `subscription`, … |
 *
 * A module that wants to *report* something does it over HTTP, and a module
 * that wants to *enforce* something does not: enforcement is a moderator's
 * decision on a case, and there is no service call for it.
 *
 * ## The registrations this module makes into other modules' registries
 *
 * - `RestrictionEligibilityHook` → `ModeEligibilityRegistry` (PDD §6 step 3).
 *   This is what makes "a restricted account cannot create an event" a
 *   `deny('mode')` from the same pipeline every other gate runs through.
 * - `TrustDataRightsContributor` → `DataRightsRegistry` (`AUTH-6`). A module
 *   holding personal data that is absent from a composition root is a module
 *   whose rows survive an erasure, silently — see `api-worker.module.ts`.
 * - `TrustSupportContributor` → its own `SupportConsoleRegistry`, claiming
 *   `moderation` and `appeals`. It goes through the registry rather than being
 *   read directly by the console it lives beside, so that every panel has the
 *   same failure behaviour.
 *
 * ## `SUPPORT_CONVERSATIONS` is bound elsewhere
 *
 * `modules/social` owns `conversations` and `messages`. `AdminSupportController`
 * injects the token, and `SocialModule` — which is `@Global()` and is imported
 * *before* this module in both composition roots — provides it. A process that
 * did not include `SocialModule` would fail to resolve it at boot, loudly,
 * which is the right failure: a support console with a silently missing
 * conversation viewer is worse than one that will not start.
 *
 * ## No `forRoot()`, and no processors
 *
 * Unlike every other module opened since P09 there is nothing to split between
 * `api-core` and `api-worker`, because there is **no background work**.
 * Restriction expiry is a predicate in the read query rather than a sweep, and
 * an appeal window is measured against `resolved_at` rather than enforced by a
 * job. A scheduler here would be a thing that could fall behind, and the two
 * facts it would maintain are both cheaper to compute than to store.
 */

import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminAppealsController } from './appeals/admin-appeals.controller.js';
import { AppealService } from './appeals/appeal.service.js';
import { MeAppealsController } from './appeals/me-appeals.controller.js';
import { AdminCasesController } from './cases/admin-cases.controller.js';
import { CaseRoutingService } from './cases/case-routing.service.js';
import { CaseService } from './cases/case.service.js';
import { CaseStore } from './cases/case.store.js';
import { CaseRow } from './entities/case.entity.js';
import { ReportRow } from './entities/report.entity.js';
import { UserRestrictionRow } from './entities/user-restriction.entity.js';
import { AdminRestrictionsController } from './enforcement/admin-restrictions.controller.js';
import { EnforcementService } from './enforcement/enforcement.service.js';
import { RestrictionEligibilityHook } from './enforcement/restriction-eligibility.hook.js';
import { RESTRICTIONS } from './enforcement/restriction.port.js';
import { RestrictionService } from './enforcement/restriction.service.js';
import { RestrictionStore } from './enforcement/restriction.store.js';
import { POLICY_SCAN } from './policy/policy-scan.port.js';
import { PolicyScanService } from './policy/policy-scan.service.js';
import { AdminModerationQueuesController } from './queues/admin-queues.controller.js';
import { ModerationQueueRegistry } from './queues/moderation-queue.registry.js';
import { ReportReasonService } from './reasons/report-reason.service.js';
import { ReportService } from './reports/report.service.js';
import { TrustReportsProvider } from './reports/trust-reports.provider.js';
import { TRUST_DETECTIONS } from './detections/trust-detections.port.js';
import { TrustDetectionsProvider } from './detections/trust-detections.provider.js';
import { TRUST_REPORTS } from './reports/trust-reports.port.js';
import { ReportStore } from './reports/report.store.js';
import { ReportsController } from './reports/reports.controller.js';
import { AdminSupportController } from './support/admin-support.controller.js';
import { SupportConsoleRegistry } from './support/support-console.registry.js';
import { TrustDataRightsContributor } from './trust-data-rights.contributor.js';
import { TrustSupportContributor } from './trust-support.contributor.js';
import { TrustEvents } from './trust.events.js';
import { LocationFixService } from './location/location-fix.service.js';
import { MeLocationController } from './location/me-location.controller.js';
import { AdminVerificationController } from './verification/admin-verification.controller.js';
import { MeVerificationController } from './verification/me-verification.controller.js';
import { TRUST_VERIFICATION_ENTITIES } from './verification/person-verification.entity.js';
import { PersonVerificationService } from './verification/person-verification.service.js';
import { PersonVerificationStore } from './verification/person-verification.store.js';
import { FaceCompareService } from './verification/providers/face-compare.js';
import {
  IdVerificationProviders,
  VeriffAdapter,
} from './verification/providers/id-verification.js';
import { VerificationDataRightsContributor } from './verification/verification-data-rights.contributor.js';
import { VerificationMediaOwnerContributor } from './verification/verification-media-owner.contributor.js';
import { VeriffWebhookController } from './verification/veriff-webhook.controller.js';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CaseRow,
      ReportRow,
      UserRestrictionRow,
      ...TRUST_VERIFICATION_ENTITIES,
    ]),
  ],
  controllers: [
    ReportsController,
    MeAppealsController,
    AdminCasesController,
    AdminAppealsController,
    AdminRestrictionsController,
    AdminModerationQueuesController,
    AdminSupportController,
    // P70 · `VER-1`, `GEO-3`.
    MeVerificationController,
    AdminVerificationController,
    VeriffWebhookController,
    MeLocationController,
  ],
  providers: [
    // Stores.
    CaseStore,
    ReportStore,
    RestrictionStore,

    // Registries this module owns.
    ModerationQueueRegistry,
    SupportConsoleRegistry,

    // Services.
    TrustEvents,
    ReportReasonService,
    CaseRoutingService,
    RestrictionService,
    EnforcementService,
    CaseService,
    ReportService,
    AppealService,
    PolicyScanService,

    /*
     * The three registrations into registries. Each does its work in
     * `onModuleInit` and is injected by nothing, which is the point of the
     * pattern — see the header.
     */
    RestrictionEligibilityHook,
    TrustDataRightsContributor,
    TrustSupportContributor,

    { provide: RESTRICTIONS, useExisting: RestrictionService },
    { provide: POLICY_SCAN, useExisting: PolicyScanService },
    // P50. Event comments and group discussions file here and keep their own queue.
    TrustReportsProvider,
    { provide: TRUST_REPORTS, useExisting: TrustReportsProvider },
    // P64. A case opened by a rule: `RPS-7`'s cheat scan files here with no reporter.
    TrustDetectionsProvider,
    { provide: TRUST_DETECTIONS, useExisting: TrustDetectionsProvider },
    /*
     * P70 · `VER-1`. Selfie and ID verification: the attempts, the two provider
     * seams (face compare, ID), the review queue. The compare job's processor
     * is `TrustJobsModule`, imported by `api-worker` alone.
     */
    PersonVerificationStore,
    PersonVerificationService,
    FaceCompareService,
    VeriffAdapter,
    IdVerificationProviders,
    VerificationMediaOwnerContributor,
    VerificationDataRightsContributor,
    // P70 · `GEO-3`. A reported GPS fix, checked for spoofing.
    LocationFixService,
  ],
  exports: [
    // The four seams P25 shipped, and P50's fifth.
    RESTRICTIONS,
    TRUST_REPORTS,
    TRUST_DETECTIONS,
    POLICY_SCAN,
    // P70: for `TrustJobsModule`'s processor, which lives in its own module.
    PersonVerificationService,
    ModerationQueueRegistry,
    SupportConsoleRegistry,
  ],
})
export class TrustModule {}
