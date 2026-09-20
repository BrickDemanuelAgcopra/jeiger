/**
 * `GET /search` and `GET /search/filters` (`SRCH-1`, `SRCH-3`, `BIZ-6`).
 *
 * The arrangement `product.dto.ts` established: `class-validator` for the shape
 * the route accepts, because the global `ValidationPipe` runs with `whitelist`
 * and `forbidNonWhitelisted` and an undeclared field is a 400 before any code
 * sees it. `SearchQuerySchema` in `@jeiger/contracts` says the same thing to
 * every client that validates before sending; this is the copy the server does
 * not trust them for.
 *
 * ## Why the query is flat, and `GET`
 *
 * A search has to be a **link**: shareable, bookmarkable, crawlable and
 * cacheable. That rules out a POST body, and it means the nested halves of
 * `SearchQuery` — the point, the viewport, the attribute map — arrive as flat
 * parameters and are reassembled by the controller. `lat`/`lon` rather than a
 * `near` object, `north`/`south`/`east`/`west` rather than `bounds`, and
 * repeated `attr=field:value` rather than a nested record.
 *
 * The reassembled object is then parsed by `SearchQuerySchema`, so the three
 * cross-field rules — a radius or a viewport but not both, a distance sort with
 * something to measure from, a date window that runs forwards — are enforced
 * exactly once, by the schema every client already applies.
 *
 * ## `@Type(() => Boolean)` is not what it looks like
 *
 * `class-transformer` maps `Boolean('false')` to `true`, so a coerced boolean
 * query parameter would make `?openNow=false` mean "open now". Every boolean
 * here is therefore declared as a two-value string enum and converted by the
 * controller — the same trap `ProductSearchQueryDto`'s `featuredOnly` has, and
 * the reason it is spelled out rather than repeated.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import {
  EVENT_FORMATS,
  MAX_PAGE_SIZE,
  PRICE_LEVELS,
  SEARCH_ENTITY_TYPES,
  SEARCH_SORTS,
  TIME_OF_DAY_BANDS,
  type EventFormat,
  type SearchEntityType,
  type SearchSort,
  type TimeOfDayBand,
} from '@jeiger/contracts';

import { QueryArray } from '../../../common/decorators/query-array.decorator.js';

/** `'true'` / `'false'` — see the header for why this is not a boolean. */
export const BOOLEAN_STRINGS = ['true', 'false'] as const;
export type BooleanString = (typeof BOOLEAN_STRINGS)[number];

export class SearchQueryDto {
  @ApiPropertyOptional({ description: 'Free text. Absent searches by filters alone.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  q?: string;

  @ApiPropertyOptional({
    enum: SEARCH_ENTITY_TYPES,
    isArray: true,
    description:
      'Absent searches every public index `search.index_rules` enables; `people` is never searched.',
  })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(SEARCH_ENTITY_TYPES.length)
  @IsIn(SEARCH_ENTITY_TYPES, { each: true })
  types?: SearchEntityType[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  topicIds?: string[];

  @ApiPropertyOptional({ format: 'uuid', description: 'A geo node — "in London".' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional({ description: 'Near-me latitude. Paired with `lon`.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ description: 'Near-me longitude. Paired with `lat`.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lon?: number;

  @ApiPropertyOptional({ description: 'Falls back to `search.default_radius_km`.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(20_037)
  radiusKm?: number;

  @ApiPropertyOptional({ description: 'Map viewport. All four edges or none.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  north?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  south?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  east?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  west?: number;

  @ApiPropertyOptional({ enum: BOOLEAN_STRINGS })
  @IsOptional()
  @IsIn(BOOLEAN_STRINGS)
  openNow?: BooleanString;

  @ApiPropertyOptional({ enum: PRICE_LEVELS, isArray: true })
  @IsOptional()
  @QueryArray(Number)
  @IsArray()
  @ArrayMaxSize(PRICE_LEVELS.length)
  @IsIn(PRICE_LEVELS, { each: true })
  priceLevels?: number[];

  @ApiPropertyOptional({ minimum: 0, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(10)
  minRating?: number;

  @ApiPropertyOptional({ enum: BOOLEAN_STRINGS })
  @IsOptional()
  @IsIn(BOOLEAN_STRINGS)
  venueCapable?: BooleanString;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @Length(1, 60, { each: true })
  badges?: string[];

  @ApiPropertyOptional({ enum: BOOLEAN_STRINGS })
  @IsOptional()
  @IsIn(BOOLEAN_STRINGS)
  hasMedia?: BooleanString;

  @ApiPropertyOptional({ description: 'Events starting at or after this instant.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  dateFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  dateTo?: string;

  @ApiPropertyOptional({ enum: EVENT_FORMATS, isArray: true })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(EVENT_FORMATS.length)
  @IsIn(EVENT_FORMATS, { each: true })
  formats?: EventFormat[];

  @ApiPropertyOptional({ enum: TIME_OF_DAY_BANDS, isArray: true })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(TIME_OF_DAY_BANDS.length)
  @IsIn(TIME_OF_DAY_BANDS, { each: true })
  timesOfDay?: TimeOfDayBand[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Taxonomy filters, repeated: `attr=wifi:true`, `attr=parking:street,lot`, ' +
      '`attr=capacity:20..100`. The field is the attribute’s `filterMapping.field`; ' +
      '`GET /search/filters` lists what is available.',
  })
  @IsOptional()
  /*
   * Repeated only — deliberately *not* comma-split, unlike every other list
   * here. A terms filter carries its own commas (`attr=parking:street,lot`),
   * and splitting on them would turn one filter into two malformed ones.
   */
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(3, 400, { each: true })
  attr?: string[];

  @ApiPropertyOptional({ enum: SEARCH_SORTS })
  @IsOptional()
  @IsIn(SEARCH_SORTS)
  sort?: SearchSort;

  @ApiPropertyOptional({ description: 'Opaque. Echo `nextCursor` back.' })
  @IsOptional()
  @IsString()
  @Length(1, 4096)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  /**
   * `SRCH-2`: read `q` as a sentence first.
   *
   * Opt-in, and a two-value string for the reason every other boolean here is
   * one — `Boolean('false')` is `true`. A client that asks gets the
   * `interpreted` field back so it can show the chips and let the reader take
   * them off; a client that does not ask gets exactly the search it always had.
   */
  @ApiPropertyOptional({
    enum: BOOLEAN_STRINGS,
    description:
      'Interpret `q` as a phrase — categories, a place, price, open-now, time of day — before ' +
      'searching. What was understood comes back in `interpreted`; a filter you set explicitly ' +
      'always wins. Silently ignored when no natural-language prompt is configured.',
  })
  @IsOptional()
  @IsIn(BOOLEAN_STRINGS)
  nl?: BooleanString;
}

export class FilterPanelQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Narrow the panel to the attribute families this category claims.',
  })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;
}

/* --------------------------------------------------------------- responses */

/**
 * Swagger shapes only.
 *
 * The bodies are `SearchResponse` and `SearchFilterPanel` from
 * `@jeiger/contracts`; these classes exist so `/docs` renders something other
 * than `object`, which is the arrangement every other module's response classes
 * follow.
 */
/**
 * `GET /search/suggest` — `SRCH-2`'s type-ahead.
 *
 * `types` narrows only the `entity` suggestions; a category or a phrase belongs
 * to no index. `people` is *accepted* by the enum and then dropped by the
 * service (`PUBLIC_SEARCH_TYPES`), exactly as `/search` drops it — asking for a
 * type the platform does not search is an empty section, not a malformed
 * request.
 */
export class SuggestQueryDto {
  @ApiProperty({ description: 'The prefix typed so far.' })
  @IsString()
  @Length(1, 200)
  q!: string;

  @ApiPropertyOptional({ enum: SEARCH_ENTITY_TYPES, isArray: true })
  @IsOptional()
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(SEARCH_ENTITY_TYPES.length)
  @IsIn(SEARCH_ENTITY_TYPES, { each: true })
  types?: SearchEntityType[];
}

export class SuggestResponseDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  suggestions!: unknown[];
}

export class TrendingResponseDto {
  @ApiProperty({ description: 'Inclusive, `YYYY-MM-DD`.' })
  from!: string;

  @ApiProperty({ description: 'Inclusive, `YYYY-MM-DD`.' })
  to!: string;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  terms!: unknown[];
}

/**
 * `POST /search/voice` — what comes back from a recording.
 *
 * `text` may be empty: a recording of silence transcribes to nothing, which is
 * a result rather than an error.
 */
export class VoiceSearchResponseDto {
  @ApiProperty({ description: 'The transcript. Empty for a recording with no speech in it.' })
  text!: string;

  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'What the transcript was understood as, when natural-language parsing is configured. ' +
      'Null for every way of not having one.',
  })
  interpretation!: unknown;
}

export class SearchResponseDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  items!: unknown[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty({ description: 'Approximate above ten thousand; never used for paging.' })
  total!: number;

  @ApiPropertyOptional({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description:
      'Present only for `nl=true`: the filters the phrase was understood to mean, and which of ' +
      'them were inferred, so a client can show them back and let the reader remove one.',
  })
  interpreted?: unknown;
}

export class SearchFilterPanelDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  groups!: unknown[];
}
