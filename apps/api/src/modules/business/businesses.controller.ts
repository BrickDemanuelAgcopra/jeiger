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

import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PUBLIC_BUSINESS_STATUSES, type ConfigContext } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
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
import { BusinessService } from './listing/business.service.js';
import { VenueService } from './venue/venue.service.js';

@ApiTags('businesses')
@Controller({ path: 'businesses', version: '1' })
export class BusinessesController {
  constructor(
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
    private readonly venues: VenueService,
    private readonly badges: BusinessBadgeService,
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
  async get(@Param() params: BusinessRefParamDto): Promise<BusinessResponse> {
    const row = await this.published(params.idOrSlug);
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
  async schedule(@Param() params: BusinessRefParamDto): Promise<ScheduleResponse> {
    const row = await this.published(params.idOrSlug);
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

  /** A listing the public may see, or a 404. */
  private async published(idOrSlug: string): Promise<BusinessRow> {
    const row = await this.businesses.getByIdOrSlug(idOrSlug).catch(() => undefined);
    if (row === undefined || !PUBLIC_BUSINESS_STATUSES.includes(row.status)) {
      throw new NotFoundException('No such business.');
    }
    return row;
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
    const [badges, openState, timezone, venueBookable] = await Promise.all([
      this.badges.badgesOf(row, context),
      this.hours.openState(row),
      this.hours.timezoneOf(row),
      row.venueCapable ? this.venues.isEligibleVenue(row.id) : Promise.resolve(false),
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
      badges,
      openState: openState as BusinessResponse['openState'],
      timezone,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
