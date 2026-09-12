/**
 * Request and response shapes for `modules/geo` (`GEO-1`, `GEO-2`).
 *
 * The division of labour `EligibilityRuleBodyDto` established: `class-validator`
 * checks the envelope at the Nest boundary — types, ranges, enums — and the
 * shared zod schema checks the parts that are a *rule*, the cross-field
 * invariants no decorator expresses ("a country has no parent", "a service area
 * is exactly one shape"). The zod half is shared with the admin console, so the
 * console can refuse the same payload before offering to save it.
 *
 * Query DTOs carry `@Type(() => Number)` where they take a number: a query
 * string is text, and the global `ValidationPipe` runs with `transform: true`
 * precisely so a handler receives `25` rather than `'25'`.
 */

import {
  DISTANCE_ALGORITHMS,
  FEATURE_KEYS,
  GEOCODER_PROVIDERS,
  LOCATION_KINDS,
  LOCATION_SOURCES,
  MAX_PAGE_SIZE,
  SERVICE_AREA_OWNER_TYPES,
  type DistanceAlgorithm,
  type GeocoderProvider,
  type LocationKind,
  type LocationSource,
  type ServiceAreaOwnerType,
  type SettingOrigin,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

/* ------------------------------------------------------------------- shared */

export class LocationIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class CoordinatesDto {
  @ApiProperty({ example: 40.7128 })
  @Type(() => Number)
  @IsLatitude()
  latitude!: number;

  @ApiProperty({ example: -74.006 })
  @Type(() => Number)
  @IsLongitude()
  longitude!: number;
}

export class CoordinatesResponse {
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
}

/* ---------------------------------------------------------------- locations */

export class ListLocationsQueryDto {
  @ApiPropertyOptional({ enum: LOCATION_KINDS })
  @IsOptional()
  @IsIn(LOCATION_KINDS)
  kind?: LocationKind;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Children of this node. Use `roots=true` for the countries.',
  })
  @IsOptional()
  @IsUUID('4')
  parentId?: string;

  @ApiPropertyOptional({ description: 'Only the roots — every country.' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  roots?: boolean;

  @ApiPropertyOptional({ description: 'Feature map §4 "featured cities".' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ description: 'Filter by whether JEIGER operates there.' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  supported?: boolean;

  @ApiPropertyOptional({ description: 'Prefix match on the name, case-insensitive.' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  q?: string;

  @ApiPropertyOptional({ default: 25, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class LocationBodyDto {
  @ApiProperty({ enum: LOCATION_KINDS })
  @IsIn(LOCATION_KINDS)
  kind!: LocationKind;

  @ApiPropertyOptional({ format: 'uuid', description: 'Null only for a country.' })
  @IsOptional()
  @IsUUID('4')
  parentId?: string | null;

  @ApiProperty()
  @IsString()
  @Length(1, 200)
  name!: string;

  @ApiProperty({ example: 'new-york-city' })
  @IsString()
  @Length(1, 120)
  @Matches(/^[a-z0-9][a-z0-9-]*$/u, { message: 'slug must be lower-case kebab-case' })
  slug!: string;

  @ApiPropertyOptional({ description: 'ISO-3166 code, GeoNames admin code, or the postcode.' })
  @IsOptional()
  @IsString()
  @Length(1, 24)
  code?: string | null;

  @ApiPropertyOptional({ type: CoordinatesDto, description: 'Where the map pin goes.' })
  @IsOptional()
  @IsObject()
  centroid?: unknown;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  timezone?: string | null;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string | null;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  language?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ default: true, description: 'False marks it an unsupported location.' })
  @IsOptional()
  @IsBoolean()
  supported?: boolean;

  @ApiPropertyOptional({
    description: 'Per-node overrides: displayName, defaultRadiusKm, maxRadiusKm.',
  })
  @IsOptional()
  @IsObject()
  overrides?: unknown;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  population?: number | null;
}

export class LocationBoundaryBodyDto {
  @ApiProperty({
    description:
      'A GeoJSON Polygon or MultiPolygon, or null to clear the boundary. Validated against ' +
      '`LocationBoundarySchema` and capped by `geo.max_polygon_points`.',
  })
  @IsOptional()
  @IsObject()
  boundary!: unknown;
}

export class LocationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: LOCATION_KINDS }) kind!: LocationKind;
  @ApiProperty({ format: 'uuid', nullable: true }) parentId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true }) code!: string | null;
  @ApiProperty({ type: CoordinatesResponse, nullable: true })
  centroid!: CoordinatesResponse | null;
  @ApiProperty({ description: 'Fetch it from `/geo/locations/:id/boundary`.' })
  hasPolygon!: boolean;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty({ nullable: true }) currency!: string | null;
  @ApiProperty({ nullable: true }) language!: string | null;
  @ApiProperty() featured!: boolean;
  @ApiProperty() supported!: boolean;
  @ApiProperty({ type: Object }) overrides!: Record<string, unknown>;
  @ApiProperty({ nullable: true }) externalRef!: string | null;
  @ApiProperty({ nullable: true }) population!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class LocationPageResponse {
  @ApiProperty({ type: [LocationResponse] }) items!: LocationResponse[];
  @ApiProperty() total!: number;
}

export class LocationSummaryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: LOCATION_KINDS }) kind!: LocationKind;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true }) code!: string | null;
  @ApiProperty() supported!: boolean;
}

/* ------------------------------------------------------------ radius search */

export class RadiusSearchQueryDto extends CoordinatesDto {
  @ApiPropertyOptional({
    description:
      'Clamped to `search.max_radius_km`, or the location’s `maxRadiusKm` override. Omit for ' +
      'the applicable default.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  radiusKm?: number;

  @ApiPropertyOptional({ enum: LOCATION_KINDS })
  @IsOptional()
  @IsIn(LOCATION_KINDS)
  kind?: LocationKind;

  @ApiPropertyOptional({ description: 'Include locations JEIGER does not operate in.' })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeUnsupported?: boolean;

  @ApiPropertyOptional({ maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

export class LocationDistanceResponse {
  @ApiProperty({ type: LocationResponse }) location!: LocationResponse;
  @ApiProperty({ description: 'Metres, measured with the configured algorithm.' })
  distanceM!: number;
}

export class RadiusSearchResponse {
  @ApiProperty({ description: 'The radius actually applied after clamping.' }) radiusKm!: number;
  @ApiProperty({ enum: DISTANCE_ALGORITHMS }) algorithm!: DistanceAlgorithm;
  @ApiProperty({ type: [LocationDistanceResponse] }) results!: LocationDistanceResponse[];
}

/* -------------------------------------------------------- resolve & geocode */

export class ResolveLocationQueryDto {
  @ApiPropertyOptional({
    enum: LOCATION_SOURCES,
    default: 'ip',
    description:
      '`gps` needs coordinates, `saved` needs a locationId, `ip` needs nothing — the address is ' +
      'the server’s to read, never the caller’s to assert.',
  })
  @IsOptional()
  @IsIn(LOCATION_SOURCES)
  source?: LocationSource;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;
}

export class RegionSettingsResponse {
  @ApiProperty({ format: 'uuid', nullable: true }) locationId!: string | null;
  @ApiProperty() timezone!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() language!: string;
  @ApiProperty({
    type: Object,
    description: 'Which rung answered each field: `location`, `ancestor` or `default`.',
  })
  origins!: Record<string, SettingOrigin>;
}

export class ResolvedLocationResponse {
  @ApiProperty({ enum: LOCATION_SOURCES }) source!: LocationSource;
  @ApiProperty({ type: LocationSummaryResponse, nullable: true })
  location!: LocationSummaryResponse | null;
  @ApiProperty({ type: [LocationSummaryResponse], description: 'Broadest first.' })
  path!: LocationSummaryResponse[];
  @ApiProperty({ type: CoordinatesResponse, nullable: true })
  coordinates!: CoordinatesResponse | null;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ nullable: true }) city!: string | null;
  @ApiProperty({ type: RegionSettingsResponse }) settings!: RegionSettingsResponse;
}

export class GeocodeQueryDto {
  @ApiProperty({ description: 'A free-text address.' })
  @IsString()
  @Length(2, 300)
  q!: string;

  @ApiPropertyOptional({ default: 5, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number;
}

export class ReverseGeocodeQueryDto extends CoordinatesDto {}

export class GeocodeResultResponse {
  @ApiProperty() formattedAddress!: string;
  @ApiProperty({ type: CoordinatesResponse }) coordinates!: CoordinatesResponse;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ nullable: true }) locality!: string | null;
  @ApiProperty({ nullable: true }) postalCode!: string | null;
}

export class GeocodeResponseDto {
  @ApiProperty({ enum: GEOCODER_PROVIDERS }) provider!: GeocoderProvider;
  @ApiProperty({ description: 'True when the answer came from the Redis cache.' })
  cached!: boolean;
  @ApiProperty({ type: [GeocodeResultResponse] }) results!: GeocodeResultResponse[];
}

/* ---------------------------------------------------------- geo rules (§6.2) */

export class GeoFeatureRuleBodyDto {
  @ApiProperty({ enum: FEATURE_KEYS })
  @IsIn(FEATURE_KEYS)
  featureKey!: string;

  @ApiProperty({ format: 'uuid', description: 'The node this answer applies at.' })
  @IsUUID('4')
  locationId!: string;

  @ApiProperty({ description: 'True = available here, false = not.' })
  @IsBoolean()
  allowed!: boolean;

  @ApiPropertyOptional({ description: 'Why. Copied into every audit row.' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string | null;
}

export class ListGeoRulesQueryDto {
  @ApiPropertyOptional({ enum: FEATURE_KEYS })
  @IsOptional()
  @IsIn(FEATURE_KEYS)
  featureKey?: string;
}

export class GeoFeatureRuleResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: FEATURE_KEYS }) featureKey!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty() allowed!: boolean;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) updatedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/* ---------------------------------------------------------- service areas */

export class ServiceAreaBodyDto {
  @ApiProperty({ enum: SERVICE_AREA_OWNER_TYPES })
  @IsIn(SERVICE_AREA_OWNER_TYPES)
  ownerType!: ServiceAreaOwnerType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  ownerId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  label?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'Shape 1: a named location.' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional({ type: CoordinatesDto, description: 'Shape 2, with `radiusM`.' })
  @IsOptional()
  @IsObject()
  center?: unknown;

  @ApiPropertyOptional({ description: 'Metres. Shape 2, with `center`.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  radiusM?: number | null;

  @ApiPropertyOptional({ description: 'Shape 3: a GeoJSON Polygon or MultiPolygon.' })
  @IsOptional()
  @IsObject()
  boundary?: unknown;
}

/** `/businesses/:businessId/service-area` — the listing the path names. */
export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

/**
 * The same three shapes, without the owner — `/businesses/:businessId/service-area`.
 *
 * `ownerType` and `ownerId` are absent deliberately rather than made optional:
 * the path already names the business, and `ValidationPipe` runs with
 * `forbidNonWhitelisted`, so a client that sent an owner gets a 400 instead of
 * a silently ignored field. A route that accepted one would be a route where a
 * business could write another's service area with its own permission.
 */
export class BusinessServiceAreaBodyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  label?: string | null;

  @ApiPropertyOptional({ format: 'uuid', description: 'Shape 1: a named location.' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional({ type: CoordinatesDto, description: 'Shape 2, with `radiusM`.' })
  @IsOptional()
  @IsObject()
  center?: unknown;

  @ApiPropertyOptional({ description: 'Metres. Shape 2, with `center`.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  radiusM?: number | null;

  @ApiPropertyOptional({ description: 'Shape 3: a GeoJSON Polygon or MultiPolygon.' })
  @IsOptional()
  @IsObject()
  boundary?: unknown;
}

export class ListServiceAreasQueryDto {
  @ApiProperty({ enum: SERVICE_AREA_OWNER_TYPES })
  @IsIn(SERVICE_AREA_OWNER_TYPES)
  ownerType!: ServiceAreaOwnerType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  ownerId!: string;
}

export class ServiceAreaResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: SERVICE_AREA_OWNER_TYPES }) ownerType!: ServiceAreaOwnerType;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty({ nullable: true }) label!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) locationId!: string | null;
  @ApiProperty({ type: CoordinatesResponse, nullable: true })
  center!: CoordinatesResponse | null;
  @ApiProperty({ nullable: true }) radiusM!: number | null;
  @ApiProperty() hasPolygon!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

/* ---------------------------------------------------------------- the import */

export class LocationImportBodyDto {
  @ApiPropertyOptional({
    description:
      'A GeoNames dump root. Defaults to `geo.import_source_url`. Only a URL is accepted here — ' +
      'a directory source exists for seed scripts and is deliberately not reachable over HTTP.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^https?:\/\/\S+$/u, { message: 'sourceUrl must be an http(s) URL' })
  @Length(1, 500)
  sourceUrl?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  includeAdmin1?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  includeAdmin2?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  includeCities?: boolean;

  @ApiPropertyOptional({
    description: 'Which city dump to read. `cities15000.zip` by default.',
    example: 'cities5000.zip',
  })
  @IsOptional()
  @IsString()
  @Matches(/^cities\d+\.(?:zip|txt)$/u, { message: 'citiesFile must be a GeoNames city dump name' })
  citiesFile?: string;
}

export class LocationImportAcceptedResponse {
  @ApiProperty({ description: 'The BullMQ job id, for the queue console.' }) jobId!: string;
  @ApiProperty() source!: string;
}

/* ------------------------------------------------------------------ helpers */

/**
 * A query-string boolean.
 *
 * `@Type(() => Boolean)` cannot be used for these: it calls `Boolean(value)`, and
 * `Boolean('false')` is `true` — so every one of these flags would be permanently
 * on the moment a client passed the string it means to pass. A value that is
 * neither spelling is left alone, so `@IsBoolean()` reports it rather than this
 * silently deciding what the caller meant.
 */
export function queryBoolean({ value }: TransformFnParams): unknown {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}
