/**
 * The public search surface — `SRCH-1`, `SRCH-3`, `SRCH-5`, `BIZ-6`.
 *
 * **Both routes are `@Public()`.** A directory that could not be searched
 * logged-out would not be a directory: `SRCH-1` is a consumer-facing keyword,
 * category, location and map search across five entity types, and the results
 * are the same rows a search engine crawls. Ranking never reads `request.user`
 * — personalised ranking is `SRCH-4`/P83. Since P79 the session is read for one
 * thing: the auction's sponsored results, which honour the viewer's ad-free
 * perk and frequency caps (`SPONSORED_UNITS`).
 *
 * ## There is no `@Requires()`, and that is not an oversight
 *
 * Searching is not a capability anybody sells. A `@Requires` with no
 * entitlement behind it reads as enforcement while enforcing nothing — the
 * argument `ProductsController` and `BusinessSubmissionsController` both
 * record. What applies instead is the throttler's default bucket.
 *
 * The one filter that *will* be gated is `filters.advanced` (feature map §29),
 * and it will be gated where the advanced filters actually are: `DATE-2`'s
 * people search in P65. Gating the whole endpoint for it would put every
 * business search behind a dating entitlement.
 *
 * ## The query is flat and the schema reassembles it
 *
 * A search has to be a link, so the point, the viewport and the attribute map
 * arrive as flat parameters. This controller shapes them back into a
 * `SearchQuery` and hands it to the service, which validates the whole thing
 * with the same schema every client applies. The three cross-field rules live
 * there, once.
 */

import { BadRequestException, Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SearchFilterPanel, SearchResponse } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import { buildRequestContext } from '../identity/request-context.js';
import {
  FilterPanelQueryDto,
  SearchFilterPanelDto,
  SearchQueryDto,
  SearchResponseDto,
  type BooleanString,
} from './dto/search.dto.js';
import { SearchQueryRejectedError, SearchService } from './query/search.service.js';

/**
 * The slice of the request this reads.
 *
 * The country comes from `request.geo`, which `GeoContextMiddleware` writes
 * from edge headers, and **never** from a parameter: it scopes the region-level
 * config a search resolves (`search.default_radius_km`, the time-of-day bands)
 * and it is the dimension `ANA-1` groups query analytics by. A caller who could
 * name their own would be choosing both.
 */
type GeoAwareRequest = EntitlementRequest &
  FlagRequestContext & {
    geo?: { country?: string; city?: string };
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };

@ApiTags('search')
@Controller({ path: 'search', version: '1' })
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /**
   * `GET /search` — `SRCH-1`.
   *
   * **Declared before `/filters` is not necessary here**, because `filters` is
   * a literal on a different path segment; the ordering trap `ProductsController`
   * records applies to a route that would be read as a parameter, and there is
   * no `:id` on this controller.
   */
  @Get()
  @Public()
  @ApiOperation({
    summary: 'Search businesses, products, groups and events.',
    description:
      'Keyword, category, location, near-me and map-bounds search with the SRCH-3 filters. ' +
      'Sponsored results — editorial slots, then the ads auction (ADS-1) — are pinned to the first page and ' +
      'carry `sponsored: true`; an auction result also carries `ad.impressionId` for `POST /ads/clicks`. ' +
      'Paginate by echoing `nextCursor`.',
  })
  @ApiOkResponse({ type: SearchResponseDto })
  async searchAll(
    @Query() query: SearchQueryDto,
    @Req() request: GeoAwareRequest,
  ): Promise<SearchResponse> {
    try {
      const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
      return await this.search.searchFromParams(shapeQuery(query), query.attr ?? [], {
        ...(request.geo?.country === undefined ? {} : { region: request.geo.country }),
        // P79: who is asking, for the sponsored results alone.
        viewer: {
          userId: request.user?.id,
          entitlement: buildEntitlementContext(request),
          flags: buildFlagContext(request, { platform: client.platform }),
        },
        client: { ip: client.ip, userAgent: client.userAgent, platform: client.platform },
      });
    } catch (error) {
      if (error instanceof SearchQueryRejectedError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  /**
   * `GET /search/filters` — the filter panel, derived from the taxonomy.
   *
   * Served rather than compiled into each client, because the whole point of
   * `filter_mapping_json` is that an administrator adds an attribute and it
   * becomes a filter. A panel baked into three apps would need three
   * deployments to show it.
   */
  @Get('filters')
  @Public()
  @ApiOperation({
    summary: 'The filters available, and the options each one offers.',
    description:
      'Generated from the taxonomy’s attributes and their `filterMapping`. Pass `categoryId` to ' +
      'narrow the panel to the attribute families that category claims.',
  })
  @ApiOkResponse({ type: SearchFilterPanelDto })
  async filters(@Query() query: FilterPanelQueryDto): Promise<SearchFilterPanel> {
    return this.search.filterPanel(query.categoryId);
  }
}

/**
 * Flat query parameters → the nested shape `SearchQuerySchema` validates.
 *
 * Exported for the controller test: it is the whole of the mapping, and a
 * mistake in it is a filter silently not applied.
 *
 * `attributes` is deliberately absent — the `attr` strings can only be read
 * once the attribute catalogue says what kind each one is, which the service
 * does. `undefined` keys are omitted rather than set, because
 * `SearchQuerySchema` is `.strict()` and its refinements distinguish "absent"
 * from "present and undefined".
 */
export function shapeQuery(query: SearchQueryDto): Record<string, unknown> {
  const near =
    query.lat === undefined || query.lon === undefined
      ? undefined
      : { latitude: query.lat, longitude: query.lon };

  const bounds =
    query.north === undefined ||
    query.south === undefined ||
    query.east === undefined ||
    query.west === undefined
      ? undefined
      : { north: query.north, south: query.south, east: query.east, west: query.west };

  return omitUndefined({
    q: query.q,
    types: query.types,
    categoryIds: query.categoryIds,
    topicIds: query.topicIds,
    locationId: query.locationId,
    near,
    radiusKm: query.radiusKm,
    bounds,
    openNow: asBoolean(query.openNow),
    priceLevels: query.priceLevels,
    minRating: query.minRating,
    venueCapable: asBoolean(query.venueCapable),
    badges: query.badges,
    hasMedia: asBoolean(query.hasMedia),
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    formats: query.formats,
    timesOfDay: query.timesOfDay,
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
  });
}

/**
 * `'false'` → `false`.
 *
 * Spelled out rather than `@Type(() => Boolean)`, which maps `Boolean('false')`
 * to `true` — so `?openNow=false` would mean "open now". The DTO declares these
 * as a two-value string enum for exactly this reason.
 */
function asBoolean(value: BooleanString | undefined): boolean | undefined {
  return value === undefined ? undefined : value === 'true';
}

function omitUndefined(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}
