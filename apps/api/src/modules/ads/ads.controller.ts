/**
 * The public side of advertising (P79 · `ADS-1`, `ADS-2`).
 *
 * - `GET /ads/serve` — the event-page, group-page, product-feed and phone
 *   placements ask here; search and the masonry ask the same service in
 *   process. Signed in or not: the ad-free perk needs the session when there
 *   is one, and a visitor is served by the anonymous viewer key.
 * - `POST /ads/clicks` — a click, reported by the page that drew the unit.
 * - `GET /ads/packages` — the promotion catalogue priced for a country.
 *
 * **`POST /ads/clicks` carries no `@Requires()` and no permission**, waived
 * `beacon` in the `@Requires` sweep: it is a measurement a page reports on the
 * reader's behalf, anybody may send one, and the impression id — 128 random
 * bits the server minted — is its only credential. It is `@Public()` and
 * behind the global throttler; the invalid-click rules decide what is billed,
 * and the answer is identical either way.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdClickRequestSchema,
  packagePriceFor,
  type AdPackage,
  type AdServeResponse,
  type AdUnit,
} from '@jeiger/contracts';
import { Public } from '../../common/decorators/public.decorator.js';
import { MEDIA_CARDS, type MediaCardsPort } from '../content/media/media-cards.port.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { LocationService } from '../geo/locations/location.service.js';
import { buildRequestContext } from '../identity/request-context.js';
import { AdClickDto, AdPackagesQueryDto, AdServeQueryDto } from './ads.dto.js';
import { AdsStore } from './ads.store.js';
import { toPackage } from './ads.views.js';
import { AdServer } from './serving/ad-server.service.js';
import { ClickService } from './serving/click.service.js';
import { toAdImage } from './serving/ad-image.js';

/** The slice of the request these routes read. */
export type AdsHttpRequest = EntitlementRequest &
  FlagRequestContext & {
    geo?: { country?: string; city?: string };
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };

@ApiTags('ads')
@Controller({ path: 'ads', version: '1' })
export class AdsController {
  constructor(
    private readonly server: AdServer,
    private readonly clicks: ClickService,
    private readonly store: AdsStore,
    private readonly locations: LocationService,
    @Inject(MEDIA_CARDS) private readonly media: MediaCardsPort,
  ) {}

  @Get('serve')
  @Public()
  @ApiOperation({
    summary: 'Sponsored units for one placement (ADS-1).',
    description:
      'Every unit is labelled `sponsored: true`. `adFree: true` means the viewer’s plan hides advertising (ADS-2). ' +
      'Empty when the placement is not sold here, the ads flag is off, or nothing qualifies.',
  })
  @ApiOkResponse({ description: 'The units and whether the viewer is ad-free.' })
  async serve(
    @Req() request: AdsHttpRequest,
    @Query() query: AdServeQueryDto,
  ): Promise<AdServeResponse> {
    const locationIds = await this.lineageOf(query.locationId);
    const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
    const platform = query.platform ?? client.platform;
    const result = await this.server.unitsFor({
      placement: query.placement,
      maxUnits: query.count,
      viewer: {
        userId: request.user?.id,
        entitlement: buildEntitlementContext(request),
        flags: buildFlagContext(request, { platform }),
      },
      facts: {
        country: request.geo?.country,
        ...(locationIds === undefined ? {} : { locationIds }),
        ...(query.categoryId === undefined ? {} : { categoryIds: [query.categoryId] }),
        platform,
      },
      client: { ip: client.ip, userAgent: client.userAgent },
      ...(query.pageSubjectId === undefined
        ? {}
        : { excludeSubjectIds: [query.pageSubjectId], pageSubjectId: query.pageSubjectId }),
    });

    const imageIds = result.units
      .map((unit) => unit.imageMediaId)
      .filter((id): id is string => id !== null);
    const images = imageIds.length === 0 ? new Map() : await this.media.cardsFor(imageIds);
    const units: AdUnit[] = result.units.map((unit) => ({
      impressionId: unit.impressionId,
      sponsored: true,
      placement: unit.placement,
      campaignId: unit.campaignId,
      owner: unit.owner,
      subject: unit.subject,
      headline: unit.headline,
      body: unit.body,
      cta: unit.cta,
      // An image moderation has since rejected is simply not drawn.
      image: unit.imageMediaId === null ? null : toAdImage(images.get(unit.imageMediaId)),
      destination: unit.destination,
      ...(unit.trackingPhone === undefined ? {} : { trackingPhone: unit.trackingPhone }),
      // P101g · a co-branded creative names its partner beside the brand.
      ...(unit.coBrand === undefined ? {} : { coBrand: unit.coBrand }),
    }));
    return { units, adFree: result.adFree, upgradePrompt: result.upgradePrompt };
  }

  @Post('clicks')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report a click on a sponsored unit.',
    description:
      'Answers the destination to open, or `null` for an impression past its click window. The answer is the same whether or not the click was billed.',
  })
  @ApiOkResponse({ description: '`{ destination }`.' })
  async click(
    @Req() request: AdsHttpRequest,
    @Body() body: AdClickDto,
  ): Promise<{ destination: string | null }> {
    const parsed = AdClickRequestSchema.parse(body);
    const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
    const destination = await this.clicks.click({
      impressionId: parsed.impressionId,
      userId: request.user?.id,
      ip: client.ip,
      userAgent: client.userAgent,
    });
    return { destination };
  }

  @Get('packages')
  @Public()
  @ApiOperation({
    summary: 'The promotion packages on sale, priced for a country (ADS-2).',
    description:
      'Event Boost and Featured masonry placement. A package with no price for the country or globally is left out.',
  })
  @ApiOkResponse({ description: '`{ items }`.' })
  async packages(
    @Req() request: AdsHttpRequest,
    @Query() query: AdPackagesQueryDto,
  ): Promise<{ items: AdPackage[] }> {
    const country = query.country ?? request.geo?.country;
    const items = (await this.store.listPackages(true))
      .map(({ row, prices }) => toPackage(row, prices))
      .flatMap((item) => {
        const price = packagePriceFor(item.prices, country);
        return price === null ? [] : [{ ...item, prices: [price] }];
      });
    return { items };
  }

  /** The place and everything above it, so a city page matches a region-targeted campaign. */
  private async lineageOf(locationId: string | undefined): Promise<string[] | undefined> {
    if (locationId === undefined) return undefined;
    try {
      const path = await this.locations.ancestors(locationId);
      return [...new Set([locationId, ...path.map((node) => node.id)])];
    } catch {
      return [locationId];
    }
  }
}
