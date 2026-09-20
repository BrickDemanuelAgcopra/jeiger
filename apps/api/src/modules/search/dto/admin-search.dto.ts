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
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  HYBRID_COMBINATIONS,
  HYBRID_NORMALIZATIONS,
  SEARCH_ENTITY_TYPES,
  type HybridCombination,
  type HybridNormalization,
  type SearchEntityType,
} from '@jeiger/contracts';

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

/*
 * `SRCH-2`'s four query-side settings (P83b).
 *
 * They sit beside `vector` on one screen and are a different *kind* of switch:
 * `vector` shapes the index and needs it rebuilt, these are read per search and
 * are live on the next one. The response says so rather than the console having
 * to know.
 */

export class HybridWeightsDto {
  @ApiProperty({ minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  keyword!: number;

  @ApiProperty({ minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  semantic!: number;
}

export class SearchHybridDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ enum: HYBRID_NORMALIZATIONS })
  @IsIn(HYBRID_NORMALIZATIONS)
  normalization!: HybridNormalization;

  @ApiProperty({ enum: HYBRID_COMBINATIONS })
  @IsIn(HYBRID_COMBINATIONS)
  combination!: HybridCombination;

  /**
   * The blend. That the pair must **sum to one** is checked by
   * `SearchHybridSchema` through `ConfigStore.set` rather than here, because it
   * is a rule about the two together and because the cluster enforces the same
   * rule with a 400 on every search — so a save that slipped past would break
   * search rather than the save.
   */
  @ApiProperty({ type: HybridWeightsDto })
  @ValidateNested()
  @Type(() => HybridWeightsDto)
  weights!: HybridWeightsDto;

  @ApiProperty({ minimum: 1, maximum: 10_000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  knnK!: number;

  @ApiProperty({ minimum: 10, maximum: 10_000 })
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(10_000)
  paginationDepth!: number;

  @ApiProperty({ minimum: 1, maximum: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  minQueryLength!: number;
}

export class SearchNaturalLanguageDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ description: 'The `ai_prompts` key. Nothing happens until it is registered.' })
  @IsString()
  @Length(1, 120)
  promptKey!: string;

  @ApiProperty({ minimum: 250, maximum: 30_000 })
  @Type(() => Number)
  @IsInt()
  @Min(250)
  @Max(30_000)
  timeoutMs!: number;
}

export class SearchVoiceDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ minimum: 1_024, maximum: 26_214_400 })
  @Type(() => Number)
  @IsInt()
  @Min(1_024)
  @Max(25 * 1_024 * 1_024)
  maxBytes!: number;

  @ApiProperty({ minimum: 1_000, maximum: 60_000 })
  @Type(() => Number)
  @IsInt()
  @Min(1_000)
  @Max(60_000)
  timeoutMs!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'A BCP-47 hint, or null to let the provider detect. A wrong tag is worse than none.',
  })
  @IsOptional()
  @IsString()
  @Length(2, 35)
  language!: string | null;
}

export class SearchSuggestionsDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ minimum: 1, maximum: 25 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(25)
  maxResults!: number;

  @ApiProperty({ minimum: 1, maximum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  minPrefixLength!: number;

  @ApiProperty({
    minimum: 2,
    maximum: 10_000,
    description:
      'How many searches a phrase needs before it may be shown to anybody else. Searches rather than searchers: the aggregate carries no account id.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(10_000)
  minSearches!: number;

  @ApiProperty({ minimum: 1, maximum: 90 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  trendingDays!: number;

  @ApiProperty({ minimum: 2, maximum: 10_000 })
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(10_000)
  trendingMinSearches!: number;

  @ApiProperty({ minimum: 1, maximum: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  trendingMax!: number;
}

/**
 * `SRCH-4`'s six weights (P83c).
 *
 * Every field required, because `SearchRankingWeightsSchema` is `.strict()` and
 * requires all six: a partial write would mean a term silently weighing zero,
 * which is a ranking change nobody wrote down. There is no `engagement` — no
 * document carries a signal for it, and `search-ranking.ts` says what it would
 * take (PRD §12 q572).
 */
export class SearchRankingWeightsDto {
  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: 'Distance from where the caller searched.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  location!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description:
      'Whether the result carries a category or topic the viewer has shown affinity for. Zero for anybody logged out.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  interest!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: 'How soon an event starts, or how recently anything else appeared.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  date!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: 'Reviews on a listing, or members in a group.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  popularity!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: 'The rating, over `review.rating_scale_max`.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  quality!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 100,
    description: 'Paid placement (`masonry.featured.buy`), not SRCH-5’s pinned editorial slots.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  sponsorship!: number;
}

/** What counts as a full mark for the three ranking terms that have a unit. */
export class SearchRankingScalesDto {
  @ApiProperty({
    minimum: 0,
    maximum: 20_037,
    description: 'Kilometres at which the location term has halved.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  @Max(20_037)
  locationScaleKm!: number;

  @ApiProperty({ minimum: 0, maximum: 3_650 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  @Max(3_650)
  upcomingScaleDays!: number;

  @ApiProperty({ minimum: 0, maximum: 3_650 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  @Max(3_650)
  recencyScaleDays!: number;

  @ApiProperty({
    minimum: 0,
    maximum: 10_000_000,
    description:
      'The review or member count at which the popularity term reaches 1. A reference, not a ceiling: the term is logarithmic and keeps growing slowly past it.',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  @Max(10_000_000)
  popularityReference!: number;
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

  @ApiPropertyOptional({ type: SearchHybridDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchHybridDto)
  hybrid?: SearchHybridDto;

  @ApiPropertyOptional({ type: SearchNaturalLanguageDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchNaturalLanguageDto)
  naturalLanguage?: SearchNaturalLanguageDto;

  @ApiPropertyOptional({ type: SearchVoiceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchVoiceDto)
  voice?: SearchVoiceDto;

  @ApiPropertyOptional({ type: SearchSuggestionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchSuggestionsDto)
  suggestions?: SearchSuggestionsDto;

  /**
   * `SRCH-4`. Written at **global** scope like every other field here, which is
   * the fallback each region inherits; the catalogue scopes the key at `region`
   * because a market with fifty listings wants proximity to count for less than
   * one with fifty thousand, and a per-region override is `/admin/config`.
   */
  @ApiPropertyOptional({ type: SearchRankingWeightsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchRankingWeightsDto)
  rankingWeights?: SearchRankingWeightsDto;

  @ApiPropertyOptional({ type: SearchRankingScalesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchRankingScalesDto)
  rankingScales?: SearchRankingScalesDto;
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

  @ApiProperty({ type: SearchHybridDto })
  hybrid!: SearchHybridDto;

  @ApiProperty({ type: SearchNaturalLanguageDto })
  naturalLanguage!: SearchNaturalLanguageDto;

  @ApiProperty({ type: SearchVoiceDto })
  voice!: SearchVoiceDto;

  @ApiProperty({ type: SearchSuggestionsDto })
  suggestions!: SearchSuggestionsDto;

  /**
   * `SRCH-4`'s weights, or **null** where nobody has written any.
   *
   * `null` is not "zero everywhere": it is the state `ranking.weights` ships
   * in, and in it no `function_score` is built at all. A console must render
   * the difference, because "relevance only, as shipped" and "an administrator
   * decided every term is worth nothing" are two different decisions and only
   * one of them has an author.
   */
  @ApiProperty({ type: SearchRankingWeightsDto, nullable: true })
  rankingWeights!: SearchRankingWeightsDto | null;

  @ApiProperty({ type: SearchRankingScalesDto })
  rankingScales!: SearchRankingScalesDto;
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
