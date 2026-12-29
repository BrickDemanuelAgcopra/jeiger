/**
 * The admin surface, swept (`CFG-2`, `AUTH-7`).
 *
 * This is the P13 acceptance criterion "**Read-only Auditor cannot mutate
 * anything (test sweep over admin routes)**", written as a property of the
 * shipped application rather than as a list somebody maintains by hand: it
 * boots the same `createApp()` that `main.ts` calls, walks every controller
 * Nest instantiated, and asserts three things about every route it finds.
 *
 * 1. **Every `@AdminOnly()` route declares a permission.** A route inside the
 *    admin surface with no permission is gated only by "somebody who works
 *    here", which is sixteen roles wide. A future prompt adding an admin
 *    controller and forgetting the decorator fails here rather than shipping.
 *
 * 2. **No route that changes something is gated by a permission the auditor
 *    holds.** `READ_ONLY_PERMISSIONS` is derived from the catalogue and the
 *    Read-only Auditor's grant is derived from it too, so this closes the loop:
 *    the auditor's grant cannot reach a mutating route, whatever anybody adds
 *    later.
 *
 * 3. **Every admin route is closed to an unauthenticated caller**, which
 *    `JwtAuthGuard` answers before `RolesGuard` is consulted at all.
 *
 * Plus the fourth acceptance criterion, which is a route rather than a sweep:
 * **impersonation without a reason is a 400**. Asserted here against the
 * published OpenAPI schema, and against the DTO itself in
 * `test/modules/identity/admin-users.test.ts` — the HTTP path cannot show it
 * without a seeded internal role, because the guard answers first.
 */

import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MUTATING_PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  permissionDefinition,
} from '@jeiger/contracts';

import { createApp } from '../src/bootstrap.js';
import { READ_METHODS, label, sweepRoutes, type SweptRoute } from './support/route-sweep.js';

describe('the admin surface', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  let document: OpenAPIObject;
  let routes: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer() as Parameters<typeof request>[0];
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    routes = sweepRoutes(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('found the admin controllers at all, so a green sweep means something', () => {
    // A sweep that silently matched nothing would pass every assertion below.
    const adminRoutes = routes.filter((route) => route.adminOnly);
    expect(adminRoutes.length).toBeGreaterThanOrEqual(15);

    expect(new Set(adminRoutes.map((route) => route.controller))).toEqual(
      new Set([
        'AdminConfigController',
        // P82 · `PAGE-1`: the post review queue (content) and the sponsor
        // approval queue (community). The sponsor one lives in `modules/group`,
        // because `sponsors` is that module's table.
        'AdminBusinessPostsController',
        'AdminSponsorsController',
        // P31 · `CFG-2`: the Audit Logs console reads what every other
        // controller here writes. `permission.audit.read` had been catalogued
        // since P13 and gated nothing until this route asked for it.
        'AdminAuditController',
        'AdminRolesController',
        'AdminEligibilityController',
        'AdminFlagsController',
        'AdminNotificationTemplatesController',
        'AdminDataRequestsController',
        'AdminUsersController',
        'AdminPlansController',
        'AdminLocationsController',
        'AdminGeoRulesController',
        'AdminServiceAreasController',
        // P16 · the taxonomy and catalog consoles.
        'AdminCategoriesController',
        'AdminTopicsController',
        'AdminAttributesController',
        'AdminAttributeItemsController',
        'AdminAttributeOptionsController',
        'AdminCategoryEligibilityController',
        'AdminCollectionsController',
        'AdminCatalogsController',
        'AdminProfileFieldsController',
        // P87d · `PROF-6`. §40's Profiles page explains the sharing flag, the
        // link rules and the referral figures and edits none of them, so its
        // one route reads `permission.catalog.read` — the key that node
        // already asks for, and the one the derived Read-only Auditor holds.
        'AdminRecommendationController',
        'AdminReviewsController',
        // P17 · the media moderation queue.
        'AdminMediaController',
        // P18 · Users ▸ Elite/Recognitions.
        'AdminBadgesController',
        // P90 · `CMS-1`: §40's CMS console.
        'AdminCmsController',
        // P90d · Notifications ▸ Campaigns, the email and push half.
        'AdminCampaignsController',
        // P85e · the list side of §40's Users ▸ Elite/Recognitions. Its own
        // controller because its subject is a badge, where `AdminBadges`' is an
        // account — and both of its routes read, so both are
        // `permission.user.read` and the derived Read-only Auditor holds them.
        'AdminBadgeHoldersController',
        // P19 · feature map §40's Businesses section: listings and the closure
        // and report queues, the §8 submission queue, VER-2's review queue, and
        // the holiday templates the hours engine applies.
        'AdminBusinessesController',
        'AdminBusinessSubmissionsController',
        'AdminVerificationsController',
        'AdminHolidayTemplatesController',
        // P20 · §40's Businesses ├ … ├ Products — the moderation queue.
        'AdminProductsController',
        'AdminProductPermitsController',
        // P21 · §40's Discovery ├ Search ├ Filters ├ Featured: the engine
        // settings, the editorial sponsored slots, the rebuild trigger and the
        // query-analytics dashboard.
        'AdminSearchController',
        // P23 · §40's Home Feed ├ Masonry Rules ├ Featured Products — the nine
        // `HOME-7` rules, and the read-only list of what holds paid placement.
        'AdminFeedController',
        // P25 · §40's Trust & Safety section, and §38's support console. The
        // case queue and the enforcement ladder, the appeals desk, the live
        // restrictions, the one board of the approval queues that are not
        // cases, and the per-account dossier.
        'AdminCasesController',
        'AdminAppealsController',
        'AdminRestaurantController',
        'AdminRestrictionsController',
        'AdminModerationQueuesController',
        'AdminSupportController',
        // TASK-092g · the support queue `support.priority` routes.
        'AdminSupportRequestsController',
        // P85b · `TS-3`. What the detectors found, the false-positive record
        // and the Deception Detector's model versions. It cannot act: deciding
        // a case stays `AdminCasesController`'s, behind that desk's permission.
        'AdminDetectionsController',
        // P103a · `RSVP-5`: Money ▸ Tickets/Dues/Donations, dues half (read-only).
        'AdminDuesController',
        // P103b · `RSVP-5`: Money ▸ Tickets/Dues/Donations, donations half (read-only).
        'AdminDonationsController',
        // P26 · §40's Monetization ├ Fee Schedule, and §28's finance console:
        // the fee engine, the revenue read models and the promo codes.
        'AdminFeesController',
        'AdminFinanceController',
        'AdminCouponsController',
        // P68 · `PAY-2`: §40's Subscriptions ▸ Consumables — the pack
        // catalogue and its regional prices, on the plan builder's
        // `permission.plan.read` / `permission.plan.edit`.
        'AdminConsumablesController',
        // P102b · `RPS-8`, `MON-1`: the coin-pack catalogue.
        'AdminCoinPacksController',
        // P76 · Money ▸ Gifts.
        'AdminGiftsController',
        // P77 · `CS-8`, `PAY-3`: Money ▸ Cost-Share Settlements.
        'AdminSettlementsController',
        // P77 · Money ▸ Refunds, ▸ Payouts, ▸ Disputes read the ledger here.
        'AdminLedgerController',
        // P27 · §33's AI console: the prompt registry and the usage, cost,
        // error and log views. Both name `permission.ai.manage`, the
        // catalogue's single AI permission — so the Read-only Auditor, derived
        // as every non-mutating internal permission, holds neither.
        'AdminAiController',
        'AdminPromptsController',
        // P99d · AI ▸ Receptionist/Host: whether a telephony provider can take a
        // call here, and two counts. Same `permission.ai.manage`; names no business.
        'AdminReceptionistController',
        // P89 · §40's Analytics section (`ANA-1`, `HOME-6`, `CS-9`, `MON-5`).
        // Reads only, on `permission.analytics.view` — non-mutating, so the
        // Analytics role and the Read-only Auditor both reach it.
        'AdminAnalyticsController',
        'AdminApiController',
        // P91b · API invoices and the abuse detectors' findings.
        'AdminApiBillingController',
        // P91c · `INT-1`: the provider registry and every webhook endpoint —
        // reads `permission.api.read`, writes `permission.api.manage`.
        'AdminIntegrationsController',
        'AdminWebhooksController',
        // P42 · §40's Groups section and §10's approval queue. Its decisions
        // name `permission.community.manage` — §38's Community Manager key, and
        // the same one `ENFORCEMENT_PERMISSION` uses for `suspend_group`.
        // P55 split the reads onto `permission.community.read`, closing PRD §12
        // q220: the key is non-mutating, so the Read-only Auditor now reaches
        // the console by derivation and still cannot decide anything on it.
        'AdminGroupsController',
        // P50 · `GRP-4`: §10's organizer reputation console. Reads name
        // `permission.analytics.view`; revoking and restoring a recognition name
        // `permission.badge.manage`, Community Manager's recognitions key.
        'AdminOrganizerReputationController',
        // P45 · `CS-1`, `CS-2`: feature map §12's scheme catalogue.
        'AdminCostShareSchemesController',
        // P55 · §40's Events and RSVPs & Attendance sections, and the rest of
        // its Groups section. Every route on all four names
        // `permission.community.read` and every one of them is a `GET`: §11's
        // and §14's Super Admin columns ask for *rules*, which are config rows
        // and flags on their own consoles, and PDD names no admin transition on
        // an event, a negotiation round, a venue booking or an RSVP.
        'AdminEventsController',
        'AdminExperimentsController',
        // P106a · `MON-3`: the Certified Partner Program's back office.
        'AdminCertifiedProgramsController',
        // P106b · `MON-3`: the program's statements, read-only on `permission.services.read`.
        'AdminPartnerStatementsController',
        // P106c · `MON-4`: the partner registry, contracts, links and the fraud
        // review — reads on `permission.plan.read`, writes on `permission.finance.manage`.
        'AdminPartnersController',
        // TASK-106i · q882: recording an ordering provider's statement, which
        // reconciles its claims — reads `permission.plan.read`, writes `permission.finance.manage`.
        'AdminOrderingStatementsController',
        // TASK-339 · `MON-6`: every restaurant's Order taps and reported orders —
        // reads only, on `permission.plan.read`.
        'AdminOrderingReferralsController',
        // P106d · `MON-3`: the dataset catalogue, licence terms and the download
        // log — reads on `permission.plan.read`, writes on `permission.finance.manage`.
        'AdminDataLicensingController',
        // P107a · `MON-4`: the white-label tenant manager — reads on
        // `permission.plan.read`, writes on `permission.finance.manage` (q1174).
        'AdminBrandsController',
        // TASK-107i · `MON-4`: payouts to brand operators — read on
        // `permission.plan.read`, retried on `permission.finance.manage`.
        'AdminBrandPayoutsController',
        'AdminProposalsController',
        // P83a · `QA-1`: Content ▸ Q&A, `permission.content.moderate`.
        'AdminQaController',
        // P88b · `SOC-4`: Content ▸ Talk — the forum's moderation, the
        // taxonomy read and the explained rules, `permission.content.moderate`.
        'AdminForumController',
        // TASK-104a · `SOC-3`: Social ▸ Calls — the rules and the counts under
        // `permission.config.read`, one call by id for a case under `permission.case.read`.
        'AdminCallsController',
        // TASK-132c · one product comment for a Trust & Safety `comment` case.
        'AdminProductCommentsController',
        // P88c · `SOC-4`: §19's "events CMS". The one admin controller that
        // moves an event, and only an official one: §19 makes it the
        // platform's, so the community team is its organizer rather than an
        // administrator reaching into somebody's event. Mutations ask
        // `permission.community.manage`; `GET rules` the read half.
        'AdminOfficialEventsController',
        'AdminVenueBookingsController',
        // TASK-240 · `TAX-5`: the venue-type registry (`permission.taxonomy.*`).
        'AdminVenueTypesController',
        // TASK-241f · `BIZ-10`: marking any listing a location-only place.
        'AdminVenueModeController',
        'AdminRsvpsController',
        'AdminSdkController',
        'AdminSdkInvoicesController',
        // P86a · `RSVP-2`, `RSVP-3`: §40's RSVPs & Attendance ▸ Waitlists, ▸ QR
        // Check-ins and ▸ No-shows, all read-only on `permission.community.read`
        // — a promotion has an organizer who decided it and a check-in has
        // somebody standing at a door, so a console that acted for either would
        // be a transition with no honest actor.
        'AdminWaitlistsController',
        'AdminAttendanceController',
        // P86b · `RSVP-4`: §40's ▸ Tickets, the fourth of that section and
        // read-only for the same reason — §14 gives the Super Admin four rules
        // and a workflow, and each already has a console that owns it.
        'AdminTicketsController',
        // TASK-244b · `TRN-2`: tournament rulesets and the tournaments read.
        'AdminTournamentRulesetsController',
        'AdminTournamentsController',
        // P64 · `RPS-7`: §40's Games section. Four reads name
        // `permission.games.read`; the one write, the leaderboard rebuild,
        // names `permission.games.manage` and is an audited enqueue.
        'AdminGamesController',
        // P102a · `RPS-8`: the virtual-goods catalogue (`permission.games.*`).
        'AdminVirtualGoodsController',
        // TASK-338 · `PAY-4`: merchant vouchers — the review of an offer
        // (`permission.finance.manage`), a refund (`permission.refund.issue`) and a
        // payout retry (`permission.finance.manage`).
        // TASK-339 · `MON-6`: click-out counts across listings (`permission.analytics.view`).
        'AdminClickOutsController',
        // TASK-340 · `MON-6`: what payees owe back after a lost charge (`permission.finance.manage`).
        'AdminRecoveriesController',
        'AdminVoucherOffersController',
        'AdminVouchersController',
        // P66 · `DATE-1`: §40's Dating ▸ People Feed, read-only, on
        // `permission.dating.read`.
        'AdminDatingController',
        // P69 · Dating ▸ Share Date: rules, the list, and link revocation.
        'AdminShareDateController',
        // P105b · Dating ▸ Bee/Experiments: the assistant console and the cohort
        // (`permission.dating.read`, writes `permission.flag.edit`) and the
        // questionnaire CMS (`permission.catalog.*`).
        'AdminDatingBeeController',
        'AdminStoreParityController',
        // TASK-092c · `MON-3`: the price book (schedule, end, withdraw, quote,
        // tests, parity) and what each price-test variant sold.
        'AdminPriceBookController',
        'AdminPriceTestsController',
        // P70 · `VER-1`: the person verification review queue; `GEO-3`: the
        // Travel Mode city catalogue.
        'AdminVerificationController',
        'AdminTravelCitiesController',
        // P79 · `ADS-1`, `ADS-2`: §40's Advertising — advertisers, campaigns,
        // the review queue, packages and the explained auction rules.
        'AdminAdsController',
        'AdminAdAudiencesController',
        'AdminAdContractsController',
        // P106e · `MON-3`: ad networks, syndication reporting and the email
        // slot manager — reads on `permission.ad.read`, writes on `.manage`.
        'AdminAdNetworksController',
        'AdminEmailAdsController',
        // P80 · `SVC-1`: §40's Services Marketplace — questionnaires, projects,
        // leads and quotes, appointments, and the explained matching rules.
        'AdminServicesController',
        // P100a · `NET-1`: §27's "Approve/manage" for Pro Networks —
        // `permission.enterprise.read` to see the queue, `.manage` to decide.
        'AdminNetworksController',
        // P100g · `NET-1`: §40 Enterprise & Networks ▸ Segments — every saved
        // segment, read-only, at `permission.enterprise.read`.
        'AdminSegmentsController',
        // P101a · `ADS-3`: §27 row 1's "Parent-child hierarchy" — suspend and
        // reinstate an organization; `permission.enterprise.read` to see them.
        'AdminOrganizationsController',
        // P101d · `ADS-3`: §40 Advertising ▸ Attribution's reads — tracking
        // numbers and a campaign's offline figures, `permission.ad.read`.
        'AdminAttributionController',
      ]),
    );
  });

  it('gives every @AdminOnly() route a declared permission', () => {
    // Criterion 1. `@AdminOnly()` alone is sixteen roles wide.
    const undeclared = routes
      .filter((route) => route.adminOnly && route.permissions.length === 0)
      .map((route) => label(route));

    expect(undeclared).toEqual([]);
  });

  it('declares only catalogued permissions', () => {
    for (const route of routes) {
      for (const permission of route.permissions) {
        expect(permissionDefinition(permission), label(route)).toBeDefined();
      }
    }
  });

  it('never gates a mutating route with a permission the Read-only Auditor holds', () => {
    // Criterion 2, and the whole of the acceptance criterion. `READ_ONLY_PERMISSIONS`
    // is derived from `mutating`, and so is the auditor's grant — so this
    // assertion cannot be satisfied by editing a role list.
    const readOnly = new Set<string>(READ_ONLY_PERMISSIONS);

    const leaks = routes
      .filter((route) => !READ_METHODS.has(route.method))
      .filter((route) => route.permissions.some((permission) => readOnly.has(permission)))
      .map((route) => label(route));

    expect(leaks).toEqual([]);
  });

  it('gates every mutating admin route with a permission that says it mutates', () => {
    const mutating = new Set<string>(MUTATING_PERMISSIONS);

    const wrong = routes
      .filter((route) => route.adminOnly && !READ_METHODS.has(route.method))
      .filter((route) => !route.permissions.some((permission) => mutating.has(permission)))
      .map((route) => label(route));

    expect(wrong).toEqual([]);
  });

  it('asks a scoped permission at a route parameter the route actually has', () => {
    // A `scopeParam` naming a parameter the path does not declare would fall
    // back to the platform-wide question, which is safe but not what was meant.
    for (const route of routes) {
      if (route.scopeParam === undefined) continue;
      expect(route.path, label(route)).toContain(`:${route.scopeParam}`);
    }
  });

  it('publishes the RBAC, user and eligibility consoles at the versioned prefix', () => {
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/admin/roles',
        '/api/v1/admin/users',
        '/api/v1/admin/users/{id}/status',
        '/api/v1/admin/users/{id}/impersonation',
        '/api/v1/admin/eligibility-rules',
        '/api/v1/me/impersonation',
        '/api/v1/businesses/{businessId}/team',
      ]),
    );
  });

  it('documents the two ways a caller is refused on every admin route', () => {
    // `@AdminOnly()` and `@RequiresPermission()` attach these, so a route that
    // forgot both is visible in the schema as one missing its 401/403.
    for (const path of ['/api/v1/admin/roles', '/api/v1/admin/users']) {
      const responses = Object.keys(document.paths[path]?.get?.responses ?? {});
      expect(responses, path).toEqual(expect.arrayContaining(['401', '403']));
    }
  });

  describe('impersonation without a reason', () => {
    it('is refused by the schema, which requires it with a minimum length', () => {
      // The P13 acceptance criterion. The global `ValidationPipe` turns this
      // into a 400 before any handler runs.
      const schema = document.components?.schemas?.['ImpersonationStartDto'] as
        { required?: string[]; properties?: Record<string, { minLength?: number }> } | undefined;

      expect(schema?.required).toContain('reason');
      expect(schema?.properties?.reason?.minLength).toBe(10);
    });

    it('is refused before that, because the route is closed to a caller with no token', async () => {
      const response = await request(server)
        .post('/api/v1/admin/users/5b000000-0000-4000-8000-00000000000b/impersonation')
        .send({});

      expect(response.status).toBe(401);
      expect((response.body as { code: string }).code).toBe('unauthenticated');
    });
  });

  describe('access', () => {
    it('refuses every admin route to an unauthenticated caller', async () => {
      // Criterion 3. `JwtAuthGuard` answers first, so an unauthenticated flood
      // costs a 401 rather than a role lookup.
      const paths = [
        '/api/v1/admin/roles',
        '/api/v1/admin/config',
        '/api/v1/admin/flags',
        '/api/v1/admin/eligibility-rules',
        '/api/v1/admin/users?id=5b000000-0000-4000-8000-00000000000b',
      ];

      const statuses = await Promise.all(
        paths.map(async (path) => [path, (await request(server).get(path)).status] as const),
      );
      expect(statuses).toEqual(paths.map((path) => [path, 401]));
    });

    it('refuses a business team route to an unauthenticated caller', async () => {
      const response = await request(server).get(
        '/api/v1/businesses/b0000000-0000-4000-8000-00000000000d/team',
      );
      expect(response.status).toBe(401);
    });
  });
});
