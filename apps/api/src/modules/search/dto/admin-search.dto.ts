/**
 * `/admin/search` request and response shapes — feature map §5's Super Admin
 * column and §40's *Discovery ├ Search ├ Filters ├ Featured*.
 *
 * `class-validator` for the shape, `@jeiger/contracts` for the *meaning*: a
 * synonym rule is checked here for being a string of a sane length and by
 * `SearchSynonymsSchema` — through `ConfigStore.set`, which parses against the
 * catalogue — for being a rule the analyzer can actually read. That second
 * check is the one that matters, because a malformed rule takes the analyzer
 * down and with it every search.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { SEARCH_ENTITY_TYPES, type SearchEntityType } from '@jeiger/contracts';

/* ------------------------------------------------------------- parameters */

export class SlotParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  slotId!: string;
}

export class SlotListQueryDto {
  @ApiPropertyOptional({ enum: SEARCH_ENTITY_TYPES })
  @IsOptional()
  @IsIn(SEARCH_ENTITY_TYPES)
  entityType?: SearchEntityType;
}

export class AnalyticsRangeQueryDto {
  @ApiProperty({ example: '2026-09-01', description: 'Inclusive, `YYYY-MM-DD`.' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ example: '2026-09-10', description: 'Inclusive, `YYYY-MM-DD`.' })
  @IsISO8601({ strict: true })
  to!: string;
}

/* ----------------------------------------------------------------- writes */

/**
 * Editing the search settings.
 *
 * Every field is optional and an absent one is left alone, because these are
 * six independent decisions edited from four different screens — the
 * `BusinessWriteSchema` arrangement, and for the same reason.
 *
 * The values are written to `config` through `ConfigStore.set`, which is what
 * validates them against the catalogue and writes the `admin_audit` row. There
 * is deliberately no second writer to that table.
 */
export class TypoToleranceDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ minimum: 1, maximum: 20 })
  @IsInt()
  @Min(1)
  @Max(20)
  minTermLength!: number;

  @ApiProperty({ enum: ['AUTO', '0', '1', '2'] })
  @IsIn(['AUTO', '0', '1', '2'])
  fuzziness!: 'AUTO' | '0' | '1' | '2';

  @ApiProperty({ minimum: 0, maximum: 5 })
  @IsInt()
  @Min(0)
  @Max(5)
  prefixLength!: number;

  @ApiProperty({ minimum: 1, maximum: 200 })
  @IsInt()
  @Min(1)
  @Max(200)
  maxExpansions!: number;
}

export class IndexRulesDto {
  @ApiProperty()
  @IsBoolean()
  business!: boolean;

  @ApiProperty()
  @IsBoolean()
  product!: boolean;

  @ApiProperty()
  @IsBoolean()
  group!: boolean;

  @ApiProperty()
  @IsBoolean()
  event!: boolean;

  @ApiProperty({ description: 'Ships off: a dating profile is not a directory entry.' })
  @IsBoolean()
  people!: boolean;
}

export class SearchVectorDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'The embedding width of the model that fills it. Required when enabled.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(16_000)
  dimension!: number | null;
}

export class UpdateSearchSettingsDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Solr-format rules: `tea, chai` or `ny => new york`. Changing them needs a reindex.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5_000)
  @IsString({ each: true })
  @Length(3, 500, { each: true })
  synonyms?: string[];

  @ApiPropertyOptional({ type: TypoToleranceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TypoToleranceDto)
  typoTolerance?: TypoToleranceDto;

  @ApiPropertyOptional({ type: IndexRulesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => IndexRulesDto)
  indexRules?: IndexRulesDto;

  @ApiPropertyOptional({ type: SearchVectorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchVectorDto)
  vector?: SearchVectorDto;

  @ApiPropertyOptional({ minimum: 0, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  featuredSlotsMax?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  openNowHorizonDays?: number;
}

/**
 * Pinning a result (`SRCH-5`).
 *
 * `note` is required and non-empty, because an editorial placement nobody
 * explained is one nobody can review — the database says the same thing.
 */
export class FeaturedSlotWriteDto {
  @ApiProperty({ enum: SEARCH_ENTITY_TYPES })
  @IsIn(SEARCH_ENTITY_TYPES)
  entityType!: SearchEntityType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entityId!: string;

  @ApiPropertyOptional({ description: 'Pin only for this phrase. Absent pins for every search.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  query?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;

  @ApiProperty({ description: 'Why this was pinned. Read by whoever audits the placement.' })
  @IsString()
  @Length(1, 500)
  note!: string;
}

/** Rebuilding an index. */
export class ReindexRequestDto {
  @ApiPropertyOptional({
    enum: SEARCH_ENTITY_TYPES,
    isArray: true,
    description: 'Absent rebuilds every index `search.index_rules` enables.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SEARCH_ENTITY_TYPES.length)
  @IsIn(SEARCH_ENTITY_TYPES, { each: true })
  indexes?: SearchEntityType[];

  @ApiProperty({
    description:
      'Why. A rebuild is a cluster-wide operation and the audit row is what explains it later.',
  })
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/* -------------------------------------------------------------- responses */

export class SearchSettingsResponse {
  @ApiProperty({ type: [String] })
  synonyms!: string[];

  @ApiProperty({ type: TypoToleranceDto })
  typoTolerance!: TypoToleranceDto;

  @ApiProperty({ type: IndexRulesDto })
  indexRules!: IndexRulesDto;

  @ApiProperty({ type: SearchVectorDto })
  vector!: SearchVectorDto;

  @ApiProperty()
  featuredSlotsMax!: number;

  @ApiProperty()
  openNowHorizonDays!: number;
}

export class FeaturedSlotResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: SEARCH_ENTITY_TYPES })
  entityType!: SearchEntityType;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty({ type: String, nullable: true })
  query!: string | null;

  @ApiProperty({ type: String, nullable: true })
  categoryId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  locationId!: string | null;

  @ApiProperty()
  position!: number;

  @ApiProperty({ type: String, nullable: true })
  startsAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  endsAt!: string | null;

  @ApiProperty()
  note!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class ReindexAcceptedResponse {
  @ApiProperty({ description: 'The BullMQ job id, so an operator can follow it.' })
  jobId!: string;

  @ApiProperty({ enum: SEARCH_ENTITY_TYPES, isArray: true })
  indexes!: SearchEntityType[];
}

export class SearchAnalyticsResponse {
  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty()
  totalSearches!: number;

  @ApiProperty()
  totalZeroResultSearches!: number;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  topQueries!: unknown[];

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  topZeroResultQueries!: unknown[];
}
