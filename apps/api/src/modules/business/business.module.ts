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
 * ## P20 makes it a `forRoot`, and that is the one thing to get right
 *
 * `products/` ships a `@Processor('product-stats')` — the debounced counter
 * roll-up PDD §7 step 4 asks for. `BullModule.registerQueue` is what registers
 * the explorer that turns a `@Processor()` provider into a *running* BullMQ
 * worker; without it the class is instantiated, drains nothing, and no error
 * says so. So `api-core` takes `{processors: false}` and enqueues, and
 * `api-worker` takes `{processors: true}` and drains — the split
 * `NotificationModule`, `IdentityModule`, `GeoModule`, `ContentModule` and
 * `EntitlementModule` already make.
 *
 * ## `@Global()` since P23, and exporting four services and one port
 *
 * P19 wrote here that "nothing else in the graph injects anything from here
 * *yet*", and listed the prompts that would. P23 is the first: `modules/feed`
 * ranks products, on listings, with counters — three tables it may not read —
 * so it asks through `PRODUCT_FEED`, and a module has to be reachable to be
 * asked.
 *
 * `@Global()` rather than `FeedModule` importing `BusinessModule.forRoot()`,
 * and the reason is specific to a dynamic module: `forRoot` builds a fresh
 * `DynamicModule` on every call, so a second `forRoot()` in an importing module
 * would instantiate a **second** copy of this graph — a second
 * `@Processor('product-stats')`, a second set of registry contributors, and
 * two `onModuleInit`s claiming the same media owner type. The same argument
 * `SearchModule`, `GeoModule`, `ContentModule` and `NotificationModule` each
 * record for being `@Global()`.
 *
 * What leaves is still five narrow things: `BusinessService` is what P20's
 * product CRUD asks "does this listing exist and may this person edit it",
 * `VenueService` is what P44's booking flow asks "is this a bookable venue",
 * `HoursService` is what P21's indexer asks for an `open now` value at refresh
 * time, `ProductService` is P22's product lookup, and `PRODUCT_FEED` is P23's.
 * All five are service interfaces or ports — none exposes a repository or a
 * table.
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
 * - `ProductMediaOwnerContributor` claims `MEDIA_OWNER_TYPES`' `product` entry,
 *   the second of the two this module owns and a 403 on every upload since P17.
 * - `ProductDataRightsContributor` answers for the Cassandra card-action log.
 *   It is a *separate* contributor from the business one rather than a section
 *   of it, because the two erase different things in different stores for
 *   different reasons — a listing is unclaimed and a browsing history is
 *   deleted — and one method doing both would hide that.
 */

import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminBusinessesController } from './admin-businesses.controller.js';
import {
  AdminBusinessSubmissionsController,
  AdminHolidayTemplatesController,
  AdminVerificationsController,
} from './admin-business-queues.controller.js';
import { BusinessBadgeService } from './badges/business-badge.service.js';
import { BusinessDataRightsContributor } from './business-data-rights.contributor.js';
import { BusinessActivityController } from './activity/business-activity.controller.js';
import { BusinessActivityService } from './activity/business-activity.service.js';
import { BusinessListingController } from './business-listing.controller.js';
import {
  BusinessReportsController,
  BusinessSubmissionsController,
} from './business-submissions.controller.js';
import { BusinessTeamController } from './business-team.controller.js';
import { MeOrganizerVerificationController } from './verification/me-organizer-verification.controller.js';
import { BusinessEvents } from './business.events.js';
import { BusinessStore } from './business.store.js';
import {
  BusinessSubjectContributor,
  ProductSubjectContributor,
} from './content/business-subject.contributor.js';
import { BusinessSearchContributor } from './search/business-search.contributor.js';
import { ProductSearchContributor } from './search/product-search.contributor.js';
import { PRODUCT_FEED } from './products/product-feed.port.js';
import { SERVICE_PROVIDERS } from './service-providers/service-providers.port.js';
import { BUSINESS_PUBLIC_API } from './public-api/business-public-api.port.js';
import { BusinessPublicApiSource } from './public-api/business-public-api.source.js';
import { ServiceProvidersSource } from './service-providers/service-providers.source.js';
import { BUSINESS_DIGESTS } from './digest/business-digest.port.js';
import { BusinessDigestListener } from './digest/business-digest.listener.js';
import { BusinessDigestRow } from './digest/business-digest.entity.js';
import { BusinessDigestService } from './digest/business-digest.service.js';
import { BusinessDigestStore } from './digest/business-digest.store.js';
import { BUSINESS_QA } from './qa/business-qa.port.js';
import { BUSINESS_OPEN_STATE } from './hours/business-open-state.port.js';
import { BUSINESS_BRANDING } from './page/business-branding.port.js';
import { BusinessBrandingSource } from './page/business-branding.source.js';
import { BusinessOpenStateSource } from './hours/business-open-state.source.js';
import { BusinessQaSource } from './qa/business-qa.source.js';
import { ProductFeedSource } from './products/product-feed.source.js';
import { BusinessLicenceController } from './business-licence.controller.js';
import { BusinessesController } from './businesses.controller.js';
// P82 · `PAGE-1` — the page upgrades, the posts and the portfolio.
import { AdminBusinessPostsController } from './page/admin-business-page.controller.js';
import { BusinessPageController } from './page/business-page.controller.js';
import { PageBrandingService } from './page/page-branding.service.js';
import { PageUpgradesService } from './page/page-upgrades.service.js';
import { PortfolioAiService } from './portfolio/portfolio-ai.service.js';
import { PortfolioAlbumRow, PortfolioItemRow } from './portfolio/portfolio.entities.js';
import { PortfolioService } from './portfolio/portfolio.service.js';
import { PortfolioStore } from './portfolio/portfolio.store.js';
import { BusinessPageEnforcementListener } from './posts/business-page-enforcement.listener.js';
import { BusinessFollowTargetContributor } from './posts/business-follow-target.contributor.js';
import { BusinessPostPromotionService } from './posts/business-post-promotion.service.js';
import { BusinessPostRow } from './posts/business-post.entity.js';
import { BusinessPostService } from './posts/business-post.service.js';
import { BusinessPostStore } from './posts/business-post.store.js';
import { BusinessPageDataRightsContributor } from './page/business-page-data-rights.contributor.js';
import { MeBusinessesController } from './me-businesses.controller.js';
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
import { BusinessQueueContributor } from './submissions/business-queue.contributor.js';
import { AdminProductsController } from './products/admin-products.controller.js';
import { BusinessProductsController } from './products/business-products.controller.js';
import { ProductLikeRow } from './products/entities/product-like.entity.js';
import { ProductStatsDailyRow, ProductStatsRow } from './products/entities/product-stats.entity.js';
import { ProductRow } from './products/entities/product.entity.js';
import { ProductActionService } from './products/product-action.service.js';
import { ProductLikeStore } from './products/product-like.store.js';
import { ProductGiftListener } from './products/product-gift.listener.js';
import { ProductDataRightsContributor } from './products/product-data-rights.contributor.js';
import { ProductMediaOwnerContributor } from './products/product-media-owner.contributor.js';
import { ProductSearchService } from './products/product-search.service.js';
import { ProductStatsProcessor } from './products/product-stats.processor.js';
import { ProductEvents } from './products/product.events.js';
import { ProductService } from './products/product.service.js';
import { ProductStore } from './products/product.store.js';
import { AdminProductPermitsController } from './products/admin-product-permits.controller.js';
import { PermitEnforcementService } from './products/permit-enforcement.service.js';
import { PermitMediaOwnerContributor } from './products/permit-media-owner.contributor.js';
import { ProductPermitSweepScheduler } from './products/product-permit.jobs.js';
import { ProductPermitService } from './products/product-permit.service.js';
import { ProductPermitStore } from './products/product-permit.store.js';
import {
  BusinessPermitsController,
  ProductPermitsController,
} from './products/product-permits.controller.js';
import { ProductTypeService } from './products/product-type.service.js';
import { ProductTypeStore } from './products/product-type.store.js';
import { ProductVariantService } from './products/product-variant.service.js';
import { ProductVariantStore } from './products/product-variant.store.js';
import { ProductTypesController } from './products/product-types.controller.js';
import { ProductsController } from './products/products.controller.js';
import { BusinessVenueTypeRow } from './venue/business-venue-type.entity.js';
import { VenueKindService } from './venue/venue-kind.service.js';
import { VenueOffersService } from './venue/venue-offers.service.js';
import { BusinessTeeSheetsController } from './venue/tee-sheets.controller.js';
import { TeeSheetsService } from './venue/tee-sheets.service.js';
import { BusinessVenueExtrasController } from './venue/venue-extras.controller.js';
import { VenueExtrasService } from './venue/venue-extras.service.js';
import { BusinessVenuePricingController } from './venue/venue-pricing.controller.js';
import { VenuePricingService } from './venue/venue-pricing.service.js';
import { VenueSpaceRow, VenueUnitRow } from './venue/venue-unit.entity.js';
import { VenueUnitsService } from './venue/venue-units.service.js';
import {
  AdminVenueModeController,
  BusinessVenueModeController,
} from './venue/venue-mode.controllers.js';
import { VenueService } from './venue/venue.service.js';
import { LicenceSweepService } from './verification/licence-sweep.service.js';
import { VerificationService } from './verification/verification.service.js';
import { BusinessStagingSeedContributor } from './staging-seed.contributor.js';
import { BusinessAnalyticsSource } from './analytics/business-analytics.source.js';
// P101a · `ADS-3` — enterprise organizations and the import engine.
import { AdminOrganizationsController } from './organizations/admin-organizations.controller.js';
import {
  OrganizationDataRightsContributor,
  OrganizationScopeParents,
} from './organizations/organization-contributors.js';
import {
  OrganizationImportRecordRow,
  OrganizationLocationGroupMemberRow,
  OrganizationLocationGroupRow,
  OrganizationLocationRow,
  OrganizationRow,
} from './organizations/organization.entity.js';
import { OrganizationImportService } from './organizations/organization-import.service.js';
import { OrganizationPageController } from './organizations/organization-page.controller.js';
import { OrganizationPageService } from './organizations/organization-page.service.js';
import { OrganizationService } from './organizations/organization.service.js';
import { OrganizationStore } from './organizations/organization.store.js';
import {
  MyOrganizationsController,
  OrganizationsController,
} from './organizations/organizations.controller.js';
// P101b · `ADS-3` — lead routing and the port feeds, surveys and analytics read.
import { ORGANIZATION_LOCATIONS } from './organizations/organization-locations.port.js';
import { BUSINESS_SUBJECTS } from '../entitlement/can/business-subject.js';
import { OrganizationLocationsProvider } from './organizations/organization-locations.provider.js';
import { OrganizationLeadRoutingController } from './organizations/routing/lead-routing.controller.js';
import { LeadRoutingFactsRegistry } from './organizations/routing/lead-routing-facts.registry.js';
import { LeadRoutingListener } from './organizations/routing/lead-routing.listener.js';
import { LeadRoutingService } from './organizations/routing/lead-routing.service.js';
import { LeadRoutingStore } from './organizations/routing/lead-routing.store.js';

/** The one queue this module drains, and only in `api-worker`. */
const PRODUCT_QUEUES = ['product-stats'] as const;

/**
 * The classes only the worker instantiates. TASK-295: the permit sweep's
 * schedule is upserted by the worker that drains `product-stats`.
 */
const PROCESSORS: Provider[] = [ProductStatsProcessor, ProductPermitSweepScheduler];

export interface BusinessModuleOptions {
  /**
   * Whether this process *drains* the `product-stats` queue, or only enqueues
   * onto it.
   *
   * True in `api-worker`; false in `api-core`, which must not hold a BullMQ
   * worker open for a job that reads a Cassandra partition per run.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class BusinessModule {
  static forRoot(options: BusinessModuleOptions): DynamicModule {
    return {
      module: BusinessModule,
      imports: [
        TypeOrmModule.forFeature([
          BusinessRow,
          BusinessVenueTypeRow,
          VenueSpaceRow,
          VenueUnitRow,
          BusinessCategoryRow,
          BusinessAttributeValueRow,
          BusinessSpecialHoursRow,
          BusinessClosureRow,
          BusinessSubmissionRow,
          BusinessReportRow,
          HolidayTemplateRow,
          HolidayTemplateDateRow,
          VerificationRow,
          ProductRow,
          ProductStatsRow,
          ProductStatsDailyRow,
          ProductLikeRow,
          // P82 · `PAGE-1`.
          BusinessPostRow,
          PortfolioAlbumRow,
          PortfolioItemRow,
          // P84b · `AI-1`, `BIZ-6`.
          BusinessDigestRow,
          // P101a · `ADS-3`.
          OrganizationRow,
          OrganizationLocationRow,
          OrganizationLocationGroupRow,
          OrganizationLocationGroupMemberRow,
          OrganizationImportRecordRow,
        ]),
        // See the header: this is what registers BullModule's explorer, and the
        // explorer is what turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...PRODUCT_QUEUES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        // `BusinessesController` first: it declares `/businesses/venues`, and Nest
        // registers routes in the order controllers are listed. A `:idOrSlug`
        // pattern from another controller registered ahead of it would swallow the
        // literal segment.
        BusinessesController,
        // TASK-327 · the licence behind the badge. A literal second segment, shadowed by nothing.
        BusinessLicenceController,
        // `MeBusinessesController` declares `/me/businesses` — the location
        // switcher's read, on a path no other controller here touches.
        MeBusinessesController,
        BusinessListingController,
        /*
         * P82 · `PAGE-1`. After `BusinessListingController`, which declares the
         * same `businesses/:businessId` prefix: the two share no path, but
         * keeping the listing's own routes first means a future literal added
         * there is matched before anything here.
         */
        BusinessPageController,
        BusinessActivityController,
        BusinessSubmissionsController,
        BusinessReportsController,
        BusinessTeamController,
        // Likewise: `ProductsController` declares `/products/search`, which a
        // `:productId` pattern registered ahead of it would swallow.
        ProductsController,
        BusinessProductsController,
        // TASK-292 · `BIZ-12`: the product types a category offers.
        ProductTypesController,
        // TASK-295 · `BIZ-12` D: seller permits, product certifications and their review.
        BusinessPermitsController,
        ProductPermitsController,
        AdminBusinessesController,
        AdminBusinessSubmissionsController,
        AdminVerificationsController,
        // P70 · `VER-2`. The organizer kind, submitted by the account about itself.
        MeOrganizerVerificationController,
        AdminHolidayTemplatesController,
        AdminProductsController,
        AdminProductPermitsController,
        // P82 · `PAGE-1`: the post review queue. The sponsor queue is
        // `modules/group`'s, because `sponsors` is that module's table.
        AdminBusinessPostsController,
        /*
         * P101a · `ADS-3`. `/organizations` and `/admin/organizations` are paths
         * nothing else here declares; `MyOrganizationsController` adds the literal
         * `businesses/:businessId/organization`, which no listing route shadows
         * (`test/route-shadowing.e2e.test.ts`).
         */
        OrganizationsController,
        // TASK-336 · the public page, on its own path.
        OrganizationPageController,
        MyOrganizationsController,
        AdminOrganizationsController,
        // P101b: `/organizations/:id/lead-routing` and `…/lead-routes`, literals no route shadows.
        OrganizationLeadRoutingController,
        // TASK-241f · `BIZ-10`: a listing marked a location-only place.
        BusinessVenueModeController,
        AdminVenueModeController,
        // TASK-243c · `RST-7`: a golf offer's tee sheet and blocks.
        BusinessTeeSheetsController,
        BusinessVenueExtrasController,
        BusinessVenuePricingController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        BusinessAnalyticsSource,
        BusinessStore,
        BusinessEvents,
        BusinessService,
        HoursService,
        HolidayTemplateService,
        BusinessBadgeService,
        DuplicateDetectionService,
        SubmissionService,
        /*
         * P25 · feature map §31 row 5. Puts §8's submission queue on Trust &
         * Safety's one board as a count and a link; the decision stays here,
         * behind `permission.business.verify`.
         */
        BusinessQueueContributor,
        VerificationService,
        BusinessReportService,
        VenueService,
        VenueOffersService,
        VenueKindService,
        VenueUnitsService,
        TeeSheetsService,
        VenueExtrasService,
        VenuePricingService,
        BusinessActivityService,
        ProductStore,
        ProductLikeStore,
        ProductEvents,
        ProductTypeStore,
        ProductTypeService,
        // TASK-294 · `BIZ-12` C: variant axes and combinations.
        ProductVariantStore,
        ProductVariantService,
        // TASK-295 · `BIZ-12` D: permits, the publishing check and the expiry sweep.
        ProductPermitStore,
        ProductPermitService,
        PermitEnforcementService,
        // TASK-327 · `PAGE-2`: a licence expires, and warns first, with no admin click.
        LicenceSweepService,
        ProductService,
        ProductSearchService,
        ProductActionService,
        // P76 · counts a paid gift on its product (`HOME-6`).
        ProductGiftListener,
        // Attached at the class by `@WithBusinessCategoryContext()`; Nest resolves a
        // guard class from the module that declares the controller, so it has to be
        // a provider here.
        BusinessCategoryContextGuard,
        // The six registrations this module makes into other modules'
        // registries. Injected by nothing; each does its work in
        // `onModuleInit`.
        BusinessMediaOwnerContributor,
        BusinessDataRightsContributor,
        // P41 · TASK-041a. The two staging listings and their product catalogue,
        // as a `StagingSeedRegistry` contributor.
        BusinessStagingSeedContributor,
        ProductMediaOwnerContributor,
        // TASK-295: a permit's proof files (`permit`), private to the business and reviewers.
        PermitMediaOwnerContributor,
        ProductDataRightsContributor,
        /*
         * P21's two: `modules/search` may not read `businesses` or `products`,
         * so this module is what turns one into a document. They register into
         * `SearchDocumentRegistry` and are otherwise inert — in `api-core` they
         * are registered and never called, which costs nothing and keeps the
         * two composition roots identical in shape.
         *
         * A module absent from the `indexer` root is a module whose rows are
         * never indexed. That is the same class of silent failure the erasure
         * registry has, and `test/composition-roots.test.ts` is what catches it.
         */
        BusinessSearchContributor,
        ProductSearchContributor,
        /*
         * P22's two: `modules/content` may not read `businesses` or `products`
         * either, and reviews and collections need two answers about both —
         * "is it visible" and "may this person act as its owner". They register
         * into `ContentSubjectRegistry` and are otherwise inert. An entity type
         * nobody claims refuses every review and every save, so forgetting one
         * is a 404 rather than a row nothing can answer for.
         */
        BusinessSubjectContributor,
        ProductSubjectContributor,
        /*
         * P23's one. `modules/feed` may not read `products`, `businesses` or
         * `product_stats`, and the masonry ranks all three — so it asks through
         * a narrow port and this module answers with signals rather than with a
         * ranking. `product-feed.port.ts` records where that line falls and why.
         */
        ProductFeedSource,
        { provide: PRODUCT_FEED, useExisting: ProductFeedSource },
        /*
         * P80's one. `modules/services` may not read `businesses` either, and a
         * lead is about one: published, owned by whom, filed where, pinned where,
         * in which country and zone. `service-providers.port.ts` is the line.
         */
        ServiceProvidersSource,
        { provide: SERVICE_PROVIDERS, useExisting: ServiceProvidersSource },
        /*
         * P91 · `INT-1`, `MON-3`. What the public Places and Products APIs read:
         * published listings and their active products, whole. The tier's field
         * mask is the caller's (`modules/monetization/public-api`).
         */
        BusinessPublicApiSource,
        { provide: BUSINESS_PUBLIC_API, useExisting: BusinessPublicApiSource },
        /*
         * P83a's one. `modules/content` may not read `businesses` either, and a
         * Q&A section is about one: whether it is public, what it is called and
         * slugged, which categories decide whether it has a section at all, and
         * — for the RAG answer alone — the listing's own words.
         * `qa/business-qa.port.ts` is the line, and it is deliberately a second
         * port rather than a wider `SERVICE_PROVIDERS`, whose header says in as
         * many words that it carries no descriptions, hours or attributes.
         */
        BusinessQaSource,
        { provide: BUSINESS_QA, useExisting: BusinessQaSource },
        /*
         * P99a · `AIP-1`. The AI receptionist's `after_hours` mode asks whether
         * the listing is open now; `business-open-state.port.ts` is the line.
         */
        BusinessOpenStateSource,
        { provide: BUSINESS_OPEN_STATE, useExisting: BusinessOpenStateSource },
        /*
         * TASK-101o · `ADS-3`. A co-branded advertisement draws its partner's
         * logo by the listing page's own `branding` rule;
         * `business-branding.port.ts` is the line.
         */
        BusinessBrandingSource,
        { provide: BUSINESS_BRANDING, useExisting: BusinessBrandingSource },
        /*
         * P84b · `AI-1`, `BIZ-6`. The digest is written by `api-worker` and read
         * by the listing page (in this module) and by `modules/search`, which
         * decorates a page of result cards from `BUSINESS_DIGESTS` in one batch
         * rather than indexing text a job rewrites on its own schedule.
         *
         * `BusinessDigestListener` lives here rather than in the jobs module
         * because it only *enqueues*: `api-core` must be the process that hears
         * `review.created`, and the vendor call belongs to the worker.
         */
        BusinessDigestStore,
        BusinessDigestService,
        BusinessDigestListener,
        { provide: BUSINESS_DIGESTS, useExisting: BusinessDigestService },
        /*
         * P82 · `PAGE-1`. The page upgrades are resolved on the *owner's* plan,
         * so `PageUpgradesService` is what the public projection asks; the posts
         * and the portfolio are ordinary module-owned rows.
         *
         * `BusinessFollowTargetContributor` claims the `business` follow target,
         * which has been catalogued and unclaimed since P24 — so a post has an
         * audience. It takes the registry `@Optional()`, because the indexer has
         * no `SocialModule` (`test/composition-roots.test.ts` is what proves
         * that matters).
         */
        PageUpgradesService,
        PageBrandingService,
        BusinessPostStore,
        BusinessPostService,
        BusinessPostPromotionService,
        PortfolioStore,
        PortfolioService,
        PortfolioAiService,
        BusinessFollowTargetContributor,
        BusinessPageEnforcementListener,
        BusinessPageDataRightsContributor,
        // Registered as a provider so `class-validator`'s container can resolve it,
        // as in `ConfigModule` and `FlagsModule`.
        IsTeamRoleKeyConstraint,
        /*
         * P101a · `ADS-3`. `OrganizationScopeParents` is what lets a business-ladder
         * grant at an organization or a location group reach its locations
         * (ADR-141); the data-rights contributor must be built in `api-worker` too,
         * which this module is.
         */
        OrganizationStore,
        OrganizationService,
        OrganizationPageService,
        OrganizationImportService,
        OrganizationScopeParents,
        OrganizationDataRightsContributor,
        /*
         * P101b · `ADS-3` (ADR-142). The routing engine and its listener; the
         * facts registry is dependency-free so `modules/services` registers
         * into it from any root; `ORGANIZATION_LOCATIONS` is what feeds,
         * surveys and the analytics roll-up may know about organizations.
         */
        LeadRoutingStore,
        LeadRoutingService,
        LeadRoutingFactsRegistry,
        OrganizationLocationsProvider,
        { provide: ORGANIZATION_LOCATIONS, useExisting: OrganizationLocationsProvider },
        // TASK-198b · ADR-176: the listing's owner and categories for `GET /me/can?businessId=`.
        { provide: BUSINESS_SUBJECTS, useExisting: BusinessService },
        /*
         * The listener only where the facts are: `api-worker` builds
         * `ServicesModule`, whose contributor answers a quote request's category
         * and point. A consumer group is shared by class across processes, so a
         * copy in the indexer would route some leads without them.
         */
        ...(options.processors ? [...PROCESSORS, LeadRoutingListener] : []),
      ],
      exports: [
        BusinessService,
        VenueService,
        VenueOffersService,
        VenueKindService,
        VenueUnitsService,
        TeeSheetsService,
        VenueExtrasService,
        VenuePricingService,
        HoursService,
        ProductService,
        PRODUCT_FEED,
        SERVICE_PROVIDERS,
        BUSINESS_PUBLIC_API,
        BUSINESS_QA,
        BUSINESS_OPEN_STATE,
        // TASK-101o · a co-brand partner's logo, by the page's `branding` rule.
        BUSINESS_BRANDING,
        // P84b: the port `modules/search` decorates its cards from, and the
        // service `BusinessDigestJobsModule` drives — which imports nothing.
        BUSINESS_DIGESTS,
        BusinessDigestService,
        /*
         * P82 · `PAGE-1`. Exported because `BusinessPostJobsModule` — imported
         * by `api-worker` alone — needs them, and it deliberately imports
         * *nothing*: `BusinessModule` is `@Global()`, so importing
         * `forRoot(...)` there would key a second dynamic module on different
         * metadata and instantiate the whole graph twice (the P64 rule).
         */
        BusinessPostService,
        BusinessPostPromotionService,
        // P101b · `ADS-3`.
        ORGANIZATION_LOCATIONS,
        LeadRoutingFactsRegistry,
        BUSINESS_SUBJECTS,
      ],
    };
  }
}
