/**
 * `modules/business` — business listings, the hours engine, add/claim,
 * verification and venue capability (PDD §4, `BIZ-*`, `VER-2`).
 *
 * **P13 opened this module with one slice — the team — and P19 fills it in.**
 * The team came first because it is a *role* surface: a team member is a
 * `user_roles` row, and everything it needed was P13's work. It said then that
 * "nobody can bootstrap the first Owner here … at P19, from the claim flow that
 * creates the business", and `SubmissionService` is that.
 *
 * ## Not `@Global()`, and exporting three things
 *
 * Unlike `ConfigModule`, `FlagsModule`, `GeoModule`, `TaxonomyModule`,
 * `ContentModule` and `ProfileModule`, nothing else in the graph injects
 * anything from here *yet*. The three exports are for the prompts that will:
 * `BusinessService` is what P20's product CRUD asks "does this listing exist
 * and may this person edit it", `VenueService` is what P44's booking flow asks
 * "is this a bookable venue", and `HoursService` is what P21's indexer asks for
 * an `open now` value at refresh time. All three are service interfaces, which
 * is the direction CLAUDE.md's module rule asks for — none of them exposes a
 * repository or a table.
 *
 * ## What it reaches for, and how
 *
 * | Dependency | Why | Reached through |
 * |---|---|---|
 * | `ConfigStore` | every length, limit and threshold (PDD §21) | `@Global()` `ConfigModule` |
 * | `AuditService` | every admin mutation, in its own transaction | `@Global()` `ConfigModule` |
 * | `RbacService` | the team routes, and the owner grant a claim makes | `@Global()` `ConfigModule` |
 * | `CategoryService`, `AttributeService` | a listing's categories and `TAX-3` answers | `@Global()` `TaxonomyModule` |
 * | `CategoryEligibilityService` | venue search's half of `TAX-4` | `@Global()` `TaxonomyModule` |
 * | `LocationService` | the pin's location, and the zone the clock runs on | `@Global()` `GeoModule` |
 * | `MediaOwnerRegistry` | claiming the `business` owner type | `@Global()` `ContentModule` |
 * | `NotificationsService` | the §8 email verify and the §32 approval | `@Global()` `NotificationModule` |
 * | `DataRightsRegistry` | `AUTH-6` erasure and export | `@Global()` `infra` |
 * | `EventBusPublisher` | `business.updated`, `business.claimed` | `@Global()` `infra` |
 *
 * Every one is an exported service or a registry, and this module imports none
 * of their folders' internals.
 *
 * ## The three registrations it makes
 *
 * Providers that are injected by nothing and do their work in `onModuleInit` —
 * the pattern `ProfileModule` uses for the same three registries:
 *
 * - `BusinessMediaOwnerContributor` claims `MEDIA_OWNER_TYPES`' `business`
 *   entry, which has answered 403 to every upload since P17.
 * - `BusinessDataRightsContributor` answers for erasure and export. **This is
 *   why `BusinessModule` is in `api-worker.module.ts`**: CLAUDE.md's rule is
 *   that "a module absent from `api-worker.module.ts` is a module whose rows
 *   survive an erasure, silently".
 * - `BusinessCategoryContextGuard` is a guard rather than a contributor, but it
 *   is the third cross-module seam: it writes `request.categoryIds`, which
 *   `entitlement-context.ts` has said since P14 that P19 would attach.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminBusinessesController } from './admin-businesses.controller.js';
import {
  AdminBusinessSubmissionsController,
  AdminHolidayTemplatesController,
  AdminVerificationsController,
} from './admin-business-queues.controller.js';
import { BusinessBadgeService } from './badges/business-badge.service.js';
import { BusinessDataRightsContributor } from './business-data-rights.contributor.js';
import { BusinessListingController } from './business-listing.controller.js';
import {
  BusinessReportsController,
  BusinessSubmissionsController,
} from './business-submissions.controller.js';
import { BusinessTeamController } from './business-team.controller.js';
import { BusinessEvents } from './business.events.js';
import { BusinessStore } from './business.store.js';
import { BusinessesController } from './businesses.controller.js';
import { BusinessCategoryContextGuard } from './category-context.guard.js';
import { IsTeamRoleKeyConstraint } from './dto/business-team.dto.js';
import { BusinessAttributeValueRow } from './entities/business-attribute-value.entity.js';
import { BusinessCategoryRow } from './entities/business-category.entity.js';
import { BusinessClosureRow } from './entities/business-closure.entity.js';
import { BusinessReportRow } from './entities/business-report.entity.js';
import { BusinessSpecialHoursRow } from './entities/business-special-hours.entity.js';
import { BusinessSubmissionRow } from './entities/business-submission.entity.js';
import { BusinessRow } from './entities/business.entity.js';
import { HolidayTemplateDateRow, HolidayTemplateRow } from './entities/holiday-template.entity.js';
import { VerificationRow } from './entities/verification.entity.js';
import { HolidayTemplateService } from './hours/holiday-template.service.js';
import { HoursService } from './hours/hours.service.js';
import { BusinessService } from './listing/business.service.js';
import { BusinessMediaOwnerContributor } from './media/business-media-owner.contributor.js';
import { BusinessReportService } from './reports/business-report.service.js';
import { DuplicateDetectionService } from './submissions/duplicate-detection.service.js';
import { SubmissionService } from './submissions/submission.service.js';
import { VenueService } from './venue/venue.service.js';
import { VerificationService } from './verification/verification.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      BusinessRow,
      BusinessCategoryRow,
      BusinessAttributeValueRow,
      BusinessSpecialHoursRow,
      BusinessClosureRow,
      BusinessSubmissionRow,
      BusinessReportRow,
      HolidayTemplateRow,
      HolidayTemplateDateRow,
      VerificationRow,
    ]),
  ],
  controllers: [
    // `BusinessesController` first: it declares `/businesses/venues`, and Nest
    // registers routes in the order controllers are listed. A `:idOrSlug`
    // pattern from another controller registered ahead of it would swallow the
    // literal segment.
    BusinessesController,
    BusinessListingController,
    BusinessSubmissionsController,
    BusinessReportsController,
    BusinessTeamController,
    AdminBusinessesController,
    AdminBusinessSubmissionsController,
    AdminVerificationsController,
    AdminHolidayTemplatesController,
  ],
  providers: [
    BusinessStore,
    BusinessEvents,
    BusinessService,
    HoursService,
    HolidayTemplateService,
    BusinessBadgeService,
    DuplicateDetectionService,
    SubmissionService,
    VerificationService,
    BusinessReportService,
    VenueService,
    // Attached at the class by `@WithBusinessCategoryContext()`; Nest resolves a
    // guard class from the module that declares the controller, so it has to be
    // a provider here.
    BusinessCategoryContextGuard,
    // The two registrations this module makes into other modules' registries.
    // Injected by nothing; each does its work in `onModuleInit`.
    BusinessMediaOwnerContributor,
    BusinessDataRightsContributor,
    // Registered as a provider so `class-validator`'s container can resolve it,
    // as in `ConfigModule` and `FlagsModule`.
    IsTeamRoleKeyConstraint,
  ],
  exports: [BusinessService, VenueService, HoursService],
})
export class BusinessModule {}
