/**
 * The public business surface — `BIZ-1`'s read, `BIZ-4`'s venue search.
 *
 * Everything here is `@Public()`, because a business listing is a directory
 * entry: search engines, logged-out visitors and the masonry feed all read it.
 * The projection is what enforces privacy rather than the guard —
 * `ownerUserId` and the internal statuses never leave this file.
 *
 * **An unpublished listing is a 404, not a 403.** A draft awaiting the §8 queue
 * is indistinguishable from an id that was never real, which is the right
 * answer: a 403 would confirm that a listing exists at that slug and let
 * somebody enumerate what is pending.
 *
 * **`openState` is computed per request, not stored.** `evaluateOpenState`
 * takes a schedule and an instant, and "open now" is true of an instant rather
 * than of a row — a cached boolean is wrong within the hour, every hour. P21
 * denormalises it *into the index* at refresh time for filtering, which is a
 * different question with a different tolerance.
 */

import { Controller, Get, NotFoundException, Optional, Param, Query, Req } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PUBLIC_BUSINESS_STATUSES, type ConfigContext } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import type { RequestWithPrincipal } from '../identity/current-user.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { BusinessBadgeService } from './badges/business-badge.service.js';
import {
  BusinessResponse,
  BusinessRefParamDto,
  VenueSearchQueryDto,
  VenueSearchResponse,
} from './dto/business.dto.js';
import { ScheduleResponse } from './dto/hours.dto.js';
import type { BusinessRow } from './entities/business.entity.js';
import { HoursService } from './hours/hours.service.js';
import { BusinessDigestService } from './digest/business-digest.service.js';
import { BusinessService } from './listing/business.service.js';
import { PageQueryDto } from './page/business-page.dto.js';
import {
  toAlbum,
  toPublicPost,
  type PortfolioAlbumView,
  type PublicPostView,
} from './page/business-page.views.js';
import { PageUpgradesService } from './page/page-upgrades.service.js';
import { PortfolioService } from './portfolio/portfolio.service.js';
import { BusinessPostService } from './posts/business-post.service.js';
import { VenueService } from './venue/venue.service.js';

@ApiTags('businesses')
@Controller({ path: 'businesses', version: '1' })
export class BusinessesController {
  constructor(
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
    private readonly venues: VenueService,
    private readonly badges: BusinessBadgeService,
    // P82 · `PAGE-1`: what §25 sells, what the listing has published, and the
    // work it has shown.
    private readonly upgrades: PageUpgradesService,
    private readonly posts: BusinessPostService,
    private readonly portfolio: PortfolioService,
    // P84b · `AI-1`, `BIZ-6`: the generated summary, the review highlights and
    // the Popular Offerings. It answers `null` for a listing with no digest and
    // for a deployment with AI switched off — the same shape, because neither
    // is something a reader could act on.
    private readonly digests: BusinessDigestService,
    // TASK-266: an add's listing is `pending` from intake, and the dashboard
    // reads it through the two routes below (the owner's twins are shadowed,
    // `route-shadowing.e2e.test.ts`). Optional so hand-built test controllers
    // stay public-only.
    @Optional() private readonly rbac?: RbacService,
  ) {}

  /**
   * `GET /businesses/venues` — `BIZ-4`, and `EVT-4`'s "search over venue-capable
   * profiles".
   *
   * **Declared before `:idOrSlug`**, because `path-to-regexp` matches in
   * declaration order and `venues` would otherwise be read as a slug. Postgres
   * today; P21 moves it to `business_index` and P44 binds a result to a
   * booking, and `VenueSearchQuery` is fixed in `@jeiger/contracts` so neither
   * move changes the caller.
   */
  @Get('venues')
  @Public()
  @ApiOperation({
    summary: 'Venue-capable businesses, filtered by category eligibility.',
    description:
      'A listing flagged venue-capable whose category is no longer venue-eligible (`TAX-4`) is ' +
      'absent from these results, not merely unbookable.',
  })
  @ApiOkResponse({ type: VenueSearchResponse })
  async searchVenues(@Query() query: VenueSearchQueryDto): Promise<VenueSearchResponse> {
    const near =
      query.lat !== undefined && query.lon !== undefined
        ? { latitude: query.lat, longitude: query.lon }
        : undefined;

    const result = await this.venues.search({
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(near === undefined ? {} : { near }),
      ...(query.radiusKm === undefined ? {} : { radiusKm: query.radiusKm }),
      ...(query.minCapacity === undefined ? {} : { minCapacity: query.minCapacity }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.venueTypeId === undefined ? {} : { venueTypeId: query.venueTypeId }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.startsAt === undefined ? {} : { startsAt: query.startsAt }),
      ...(query.durationMin === undefined ? {} : { durationMin: query.durationMin }),
      ...(query.partySize === undefined ? {} : { partySize: query.partySize }),
    });

    return { items: result.items as VenueSearchResponse['items'], hasMore: result.hasMore };
  }

  @Get(':idOrSlug')
  @Public()
  @ApiOperation({ summary: 'One published listing, by id or slug.' })
  @ApiOkResponse({ type: BusinessResponse })
  @ApiNotFoundResponse({ description: 'No such listing, or it is not published.' })
  async get(
    @Req() request: RequestWithPrincipal,
    @Param() params: BusinessRefParamDto,
  ): Promise<BusinessResponse> {
    const row = await this.published(params.idOrSlug, request.user?.id ?? null);
    return this.project(row);
  }

  /**
   * `GET /businesses/:idOrSlug/hours` — the whole schedule and the current
   * state, so a page can render "Open until 17:00" and the week beside it
   * without two round trips.
   */
  @Get(':idOrSlug/hours')
  @Public()
  @ApiOperation({ summary: 'The schedule, and whether the listing is open right now.' })
  @ApiOkResponse({ type: ScheduleResponse })
  async schedule(
    @Req() request: RequestWithPrincipal,
    @Param() params: BusinessRefParamDto,
  ): Promise<ScheduleResponse> {
    const row = await this.published(params.idOrSlug, request.user?.id ?? null);
    const { schedule, timezone } = await this.hours.scheduleOf(row);
    const openState = await this.hours.openState(row);

    return {
      weekly: schedule.weekly,
      special: schedule.special,
      holidays: schedule.holidays,
      closures: schedule.closures,
      timezone,
      openState: openState as ScheduleResponse['openState'],
    };
  }

  /**
   * `GET /businesses/:idOrSlug/posts` — §25 row 2's "Read" column (P82).
   *
   * Published posts only, newest first. `@Public()`, because a business post is
   * a page element and a page anybody can fetch: a stranger reading a
   * restaurant's "we are closed on Monday" notice is the ordinary case.
   *
   * No `@Requires()`: a *reader* holds no capability here. Whether the business
   * may have written it is the dashboard route's question, asked when it did.
   */
  @Get(':idOrSlug/posts')
  @Public()
  @ApiOperation({ summary: 'A listing’s live posts, newest first.' })
  @ApiOkResponse({ description: 'The posts and how many there are.' })
  async listPosts(
    @Param() params: BusinessRefParamDto,
    @Req() request: FlagRequestContext,
    @Query() query: PageQueryDto,
  ): Promise<{ items: PublicPostView[]; total: number }> {
    const row = await this.published(params.idOrSlug);

    /*
     * `can()` step 1, asked here because this route carries no `@Requires()`
     * for the guard to ask it (PRD §12 q545). Off is an **empty page**, not a
     * 403: the rows are kept and simply not rendered, exactly as the portfolio
     * read below treats a lapsed `portfolio` upgrade. P82b: until then nothing
     * read this flag at all.
     */
    if (!(await this.posts.flagOn(buildFlagContext(request)))) return { items: [], total: 0 };

    const { items, total } = await this.posts.listPublic(row.id, {
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
    return { items: items.map(toPublicPost), total };
  }

  /**
   * `GET /businesses/:idOrSlug/portfolio` — §25 row 3's "View" column (P82).
   *
   * Published albums only, in the listing's own order.
   *
   * **A portfolio the listing no longer holds `portfolio` for is not shown**,
   * for the reason the logo is not: the entitlement decides what the page
   * renders, and the rows keep what the business wrote so buying the plan again
   * brings it back. `upgradesFor` answers on the owner's plan and never throws.
   */
  @Get(':idOrSlug/portfolio')
  @Public()
  @ApiOperation({ summary: 'A listing’s published portfolio albums.' })
  @ApiOkResponse({ description: 'The albums, in the listing’s order.' })
  async portfolioAlbums(
    @Param() params: BusinessRefParamDto,
  ): Promise<{ items: PortfolioAlbumView[] }> {
    const row = await this.published(params.idOrSlug);
    const upgrades = await this.upgrades.upgradesFor(row);
    if (!upgrades.portfolio) return { items: [] };

    const albums = await this.portfolio.listFor(row.id, ['published']);
    return { items: albums.map(({ album, items }) => toAlbum(album, items)) };
  }

  /**
   * A listing the public may see, or a 404. With `editorId`, also one that
   * is not live yet when that account may edit it (TASK-266: the owner of a
   * `pending` add working on it in the dashboard); everyone else still gets
   * the 404 an unpublished listing should look like from outside.
   */
  private async published(idOrSlug: string, editorId: string | null = null): Promise<BusinessRow> {
    const row = await this.businesses.getByIdOrSlug(idOrSlug).catch(() => undefined);
    if (row === undefined) throw new NotFoundException('No such business.');
    if (PUBLIC_BUSINESS_STATUSES.includes(row.status)) return row;
    if (
      editorId !== null &&
      this.rbac !== undefined &&
      (await this.rbac.can(editorId, 'permission.business.edit', row.id).catch(() => false))
    ) {
      return row;
    }
    throw new NotFoundException('No such business.');
  }

  /**
   * The public projection.
   *
   * `ownerUserId` is dropped: who owns a listing is the dashboard's business
   * and nobody else's, and it is a user id that would otherwise appear on a
   * page anybody can fetch.
   */
  private async project(row: BusinessRow): Promise<BusinessResponse> {
    const aggregate = await this.businesses.aggregate(row);
    const context: ConfigContext = await this.businesses.configContext(row.locationId);
    const [badges, certifiedPrograms, openState, timezone, venueBookable, upgrades, digest] =
      await Promise.all([
        this.badges.badgesOf(row, context),
        this.badges.certifiedProgramsOf(row.id),
        this.hours.openState(row),
        this.hours.timezoneOf(row),
        row.venueCapable ? this.venues.isEligibleVenue(row.id) : Promise.resolve(false),
        // P82 · `PAGE-1`: asked on the *owner's* plan, never the reader's, and
        // never throwing — a page whose upgrades could not be resolved renders
        // none of them rather than failing to load.
        this.upgrades.upgradesFor(row),
        this.digests.digestFor(row.id),
      ]);

    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      specialties: row.specialties,
      history: row.history,
      meetTheOwner: row.meetTheOwner,
      address: row.address,
      coordinates: aggregate.coordinates,
      locationId: row.locationId,
      phone: row.phone,
      website: row.website,
      email: row.email,
      priceLevel: row.priceLevel,
      yearsInBusiness: row.yearsInBusiness,
      categoryIds: aggregate.categories.map((category) => category.categoryId),
      primaryCategoryId:
        aggregate.categories.find((category) => category.isPrimary)?.categoryId ?? null,
      attributes: [...aggregate.attributes],
      highlights: row.highlights,
      venueCapable: row.venueCapable,
      venueCapacity: row.venueCapacity,
      venuePricing: row.venuePricing,
      venueAvailability: row.venueAvailability,
      venueBookable,
      status: row.status,
      // Never on a public page. Declared on the response type because the same
      // shape serves the dashboard, which fills it in.
      ownerUserId: null,
      claimedAt: row.claimedAt?.toISOString() ?? null,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      licenseVerifiedAt: row.licenseVerifiedAt?.toISOString() ?? null,
      /*
       * The three branded fields are present **only while the listing holds
       * `branding`**. Not cleared from the row — a plan that lapses and is
       * bought again must not cost the business its logo — but not rendered
       * either, which is what makes the entitlement a real toggle rather than a
       * label on a page that already shows everything.
       */
      upgrades,
      logoMediaId: upgrades.branding ? row.logoMediaId : null,
      cta: upgrades.branding ? row.cta : null,
      slideshowMediaIds: upgrades.branding ? row.slideshowMediaIds : [],
      badges,
      certifiedPrograms: [...certifiedPrograms],
      region: context.region ?? null,
      /*
       * Beside `description` and `highlights`, never instead of them: the
       * listing's own words are the business's and the digest is a machine's
       * reading of what other people said about it, and a page that silently
       * substituted one for the other would be putting a model's sentence
       * where the owner's is meant to be.
       */
      digest,
      openState: openState as BusinessResponse['openState'],
      timezone,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
