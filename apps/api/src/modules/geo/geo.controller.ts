/**
 * `/api/v1/geo/*` — the consumer surface of the geo module (`GEO-1`, `GEO-2`).
 *
 * **Every route here is a read, so none carries `@Requires()`.** CLAUDE.md puts
 * the feature gate on every *mutating* endpoint; this module's only mutations
 * are administrative and live under `/admin/*` with `@AdminOnly()` and a
 * permission. Nothing a consumer can reach changes anything.
 *
 * **Two of them are `@Public()` and two are not, and the split is about money.**
 * A location picker and a locale have to work on the sign-up form, before there
 * is an account — and `can()` itself answers for a logged-out visitor, so the
 * resolver has to as well. Geocoding is different: every provider bills per
 * request, and an unauthenticated forward-geocode endpoint is a cost amplifier
 * with a URL. It sits behind the global `JwtAuthGuard` and the throttler.
 */

import {
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type {
  GeocodeResponse,
  GeoJsonMultiPolygon,
  Location,
  RegionSettings,
  ResolveLocationInput,
  ResolvedLocation,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { GeocodingService, GeocodingUnavailableError } from './geocoding/geocoding.service.js';
import {
  GeocodeQueryDto,
  GeocodeResponseDto,
  ListLocationsQueryDto,
  LocationIdParamDto,
  LocationPageResponse,
  LocationResponse,
  RadiusSearchQueryDto,
  RadiusSearchResponse,
  ResolveLocationQueryDto,
  ResolvedLocationResponse,
  RegionSettingsResponse,
  ReverseGeocodeQueryDto,
} from './dto/geo.dto.js';
import {
  LocationNotFoundError,
  LocationService,
  type RadiusResult,
} from './locations/location.service.js';
import { RegionSettingsService } from './region/region-settings.service.js';
import { LocationResolver } from './resolve/location-resolver.service.js';
import type { RequestHeaders } from './ip/ip-geolocation.types.js';

const DEFAULT_PAGE = 25;

@ApiTags('geo')
@Controller({ path: 'geo', version: '1' })
export class GeoController {
  constructor(
    private readonly locations: LocationService,
    private readonly resolver: LocationResolver,
    private readonly regions: RegionSettingsService,
    private readonly geocoding: GeocodingService,
  ) {}

  @Get('locations')
  @Public()
  @ApiOperation({
    summary: 'Browse the location hierarchy.',
    description:
      'Public, because a city picker is on the sign-up form. `roots=true` lists the countries; ' +
      '`parentId` lists one node’s children; `q` is a case-insensitive prefix match on the name.',
  })
  @ApiOkResponse({ type: LocationPageResponse })
  async list(@Query() query: ListLocationsQueryDto): Promise<{ items: Location[]; total: number }> {
    return this.locations.list({
      kind: query.kind,
      parentId: query.roots === true ? null : query.parentId,
      featured: query.featured,
      supported: query.supported,
      query: query.q,
      limit: query.limit ?? DEFAULT_PAGE,
      offset: query.offset ?? 0,
    });
  }

  @Get('locations/nearby')
  @Public()
  @ApiOperation({
    summary: 'Locations within a radius of a point (`GEO-2`).',
    description:
      'The radius defaults to `search.default_radius_km` — or the containing location’s own ' +
      '`defaultRadiusKm` override — and is clamped to the corresponding ceiling rather than ' +
      'refused, because a client asking for 500km on a platform capped at 160 means "as far as ' +
      'you go". Distance is measured with `geo.distance_algorithm`.',
  })
  @ApiOkResponse({ type: RadiusSearchResponse })
  async nearby(@Query() query: RadiusSearchQueryDto): Promise<RadiusResult> {
    return this.locations.search({
      center: { latitude: query.latitude, longitude: query.longitude },
      radiusKm: query.radiusKm,
      kind: query.kind,
      includeUnsupported: query.includeUnsupported,
      limit: query.limit,
    });
  }

  @Get('locations/:id')
  @Public()
  @ApiOperation({ summary: 'One location.' })
  @ApiOkResponse({ type: LocationResponse })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async get(@Param() params: LocationIdParamDto): Promise<Location> {
    return this.locations.get(params.id).catch(rethrowNotFound);
  }

  @Get('locations/:id/boundary')
  @Public()
  @ApiOperation({
    summary: 'A location’s boundary as GeoJSON.',
    description:
      'Its own endpoint because a country’s outline is megabytes: returning it inline would make ' +
      'every list response unusable and every cache entry of one enormous.',
  })
  @ApiOkResponse({ description: 'A GeoJSON MultiPolygon.' })
  @ApiNotFoundResponse({ description: 'No such location, or it has no boundary.' })
  async boundary(@Param() params: LocationIdParamDto): Promise<GeoJsonMultiPolygon> {
    const boundary = await this.locations.boundary(params.id).catch(rethrowNotFound);
    if (boundary === undefined) {
      throw new NotFoundException(`Location ${params.id} has no boundary.`);
    }
    return boundary;
  }

  @Get('resolve')
  @Public()
  @ApiOperation({
    summary: 'Where is this caller? (`GEO-2`: GPS, IP or a saved location.)',
    description:
      'Public, because `can()` answers for a logged-out visitor and this is what tells it where ' +
      'they are. `source=ip` takes no parameters at all — the address is the server’s to read, ' +
      'never the caller’s to assert.',
  })
  @ApiOkResponse({ type: ResolvedLocationResponse })
  async resolve(
    @Query() query: ResolveLocationQueryDto,
    @Headers() headers: RequestHeaders,
  ): Promise<ResolvedLocation> {
    return this.resolver.resolve(inputFrom(query), { headers });
  }

  @Get('region-settings')
  @Public()
  @ApiOperation({
    summary: 'Timezone, currency and language for a location (feature map §4).',
    description:
      'Every field is answered: the chain is the location, then its ancestors, then ' +
      '`locale.default_*`. `origins` says which rung supplied each one.',
  })
  @ApiOkResponse({ type: RegionSettingsResponse })
  @ApiNotFoundResponse({ description: 'No such location.' })
  async regionSettings(
    @Query() query: ResolveLocationQueryDto,
    @Headers() headers: RequestHeaders,
  ): Promise<RegionSettings> {
    if (query.locationId !== undefined) {
      await this.locations.get(query.locationId).catch(rethrowNotFound);
      return this.regions.forLocation(query.locationId);
    }
    return (await this.resolver.resolve(inputFrom(query), { headers })).settings;
  }

  @Get('geocode')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Address → coordinates, through the configured provider.',
    description:
      'Authenticated on purpose: every provider bills per request. Answers are cached for ' +
      '`geo.geocode_cache_ttl_seconds`, and `cached` says whether this one was.',
  })
  @ApiOkResponse({ type: GeocodeResponseDto })
  @ApiServiceUnavailableResponse({
    description: '`geo.geocoder_provider` is `none`, or the selected provider has no credential.',
  })
  async geocode(@Query() query: GeocodeQueryDto): Promise<GeocodeResponse> {
    try {
      return await this.geocoding.geocode(query.q, query.limit);
    } catch (error) {
      throw asHttp(error);
    }
  }

  @Get('reverse-geocode')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Coordinates → address, through the configured provider.' })
  @ApiOkResponse({ type: GeocodeResponseDto })
  @ApiServiceUnavailableResponse({
    description: '`geo.geocoder_provider` is `none`, or the selected provider has no credential.',
  })
  async reverseGeocode(@Query() query: ReverseGeocodeQueryDto): Promise<GeocodeResponse> {
    try {
      return await this.geocoding.reverse({
        latitude: query.latitude,
        longitude: query.longitude,
      });
    } catch (error) {
      throw asHttp(error);
    }
  }
}

/**
 * A query string into the discriminated union.
 *
 * The union is what stops "GPS *and* a saved location" from being expressible;
 * a query string cannot carry a discriminated union on its own, so this is
 * where the two shapes are separated. A `gps` request missing a coordinate
 * falls back to `ip` rather than failing — the client asked "where am I", and
 * the edge may well know.
 */
function inputFrom(query: ResolveLocationQueryDto): ResolveLocationInput {
  if (query.source === 'saved' && query.locationId !== undefined) {
    return { source: 'saved', locationId: query.locationId };
  }
  if (query.latitude !== undefined && query.longitude !== undefined) {
    return { source: 'gps', coordinates: { latitude: query.latitude, longitude: query.longitude } };
  }
  return { source: 'ip' };
}

function rethrowNotFound(error: unknown): never {
  if (error instanceof LocationNotFoundError) throw new NotFoundException(error.message);
  throw error;
}

function asHttp(error: unknown): Error {
  if (error instanceof GeocodingUnavailableError) {
    return new ServiceUnavailableException(error.message);
  }
  return error as Error;
}
