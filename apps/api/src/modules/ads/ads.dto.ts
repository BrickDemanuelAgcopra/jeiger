/**
 * Request shapes for the ads routes (P79). class-validator for the global
 * `ValidationPipe` (whitelist, forbid unknown) and the OpenAPI document; every
 * body is then parsed again with its `@jeiger/contracts` schema in the
 * controller, which is where the cross-field rules live (a placement that
 * cannot show the subject, a window that ends before it starts).
 */

import {
  AD_BID_MODELS,
  AD_CAMPAIGN_KINDS,
  AD_CAMPAIGN_STATUSES,
  AD_CREDIT_SOURCES,
  AD_CTA_KEYS,
  AD_ADVERTISER_STATUSES,
  AD_INVOICE_STATUSES,
  AD_OBJECTIVES,
  AD_PACING_MODES,
  AD_PLACEMENTS,
  AD_PROMOTION_KINDS,
  AD_REVIEW_REASONS,
  AD_SUBJECT_TYPES,
  FLAG_PLATFORMS,
  type AdAdvertiserStatus,
  type AdBidModel,
  type AdCampaignKind,
  type AdCampaignStatus,
  type AdCreditSource,
  type AdCta,
  type AdInvoiceStatus,
  type AdObjective,
  type AdPacingMode,
  type AdPlacement,
  type AdPromotionKind,
  type AdReviewReason,
  type AdSubjectType,
  type FlagPlatform,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const MAX_MINOR = 1_000_000_000_000;

/* ---------------------------------------------------------------- pieces */

export class AdSubjectDto {
  @ApiProperty({ enum: AD_SUBJECT_TYPES })
  @IsIn(AD_SUBJECT_TYPES)
  type!: AdSubjectType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class AdTargetingDto {
  @ApiPropertyOptional({ type: [String], description: 'ISO-3166-1 alpha-2. Empty is anywhere.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(/^[A-Z]{2}$/u, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Geo hierarchy ids (a city, a region).' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  locationIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Search phrases, matched as whole words.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  keywords?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  categoryIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Interest catalogue keys.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  interests?: string[];

  @ApiPropertyOptional({
    enum: FLAG_PLATFORMS,
    isArray: true,
    description: '"Mobile" is ios + android.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsIn(FLAG_PLATFORMS, { each: true })
  platforms?: FlagPlatform[];
}

export class AdPromotionTargetingDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @Matches(/^[A-Z]{2}$/u, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  locationIds?: string[];

  /* P87a: feature map §11 asks for the Event Boost with "geo & interest"
     targeting, and `targetingMatches` has carried the dimension since P79. */
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  interests?: string[];

  @ApiPropertyOptional({ enum: FLAG_PLATFORMS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsIn(FLAG_PLATFORMS, { each: true })
  platforms?: FlagPlatform[];
}

export class AdCreativeDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  headline!: string;

  @ApiPropertyOptional({ maxLength: 140, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  body?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  imageMediaId?: string | null;

  @ApiProperty({ enum: AD_CTA_KEYS })
  @IsIn(AD_CTA_KEYS)
  cta!: AdCta;
}

export class AdLimitsDto {
  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  impressionsPerDay?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  clicksPerDay?: number | null;
}

/* -------------------------------------------------------------- requests */

export class BusinessCampaignParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  campaignId!: string;
}

export class AdCampaignWriteDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: AD_OBJECTIVES })
  @IsIn(AD_OBJECTIVES)
  objective!: AdObjective;

  @ApiProperty({ type: AdSubjectDto })
  @ValidateNested()
  @Type(() => AdSubjectDto)
  subject!: AdSubjectDto;

  @ApiProperty({ enum: AD_PLACEMENTS, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AD_PLACEMENTS.length)
  @IsIn(AD_PLACEMENTS, { each: true })
  placements!: AdPlacement[];

  @ApiPropertyOptional({ type: AdTargetingDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdTargetingDto)
  targeting?: AdTargetingDto;

  @ApiProperty({ enum: AD_BID_MODELS })
  @IsIn(AD_BID_MODELS)
  bidModel!: AdBidModel;

  @ApiProperty({ description: 'Minor units per click (CPC) or per thousand impressions (CPM).' })
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  bidMinor!: number;

  @ApiProperty({ description: 'Minor units.' })
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  dailyBudgetMinor!: number;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  monthlyBudgetMinor?: number | null;

  @ApiPropertyOptional({ enum: AD_PACING_MODES })
  @IsOptional()
  @IsIn(AD_PACING_MODES)
  pacing?: AdPacingMode;

  @ApiPropertyOptional({ type: AdLimitsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdLimitsDto)
  limits?: AdLimitsDto;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string | null;

  @ApiProperty({ type: AdCreativeDto })
  @ValidateNested()
  @Type(() => AdCreativeDto)
  creative!: AdCreativeDto;
}

export class AdPromotionPurchaseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  packageId!: string;

  @ApiProperty({ type: AdSubjectDto })
  @ValidateNested()
  @Type(() => AdSubjectDto)
  subject!: AdSubjectDto;

  @ApiProperty({ type: AdCreativeDto })
  @ValidateNested()
  @Type(() => AdCreativeDto)
  creative!: AdCreativeDto;

  @ApiPropertyOptional({ type: AdPromotionTargetingDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdPromotionTargetingDto)
  targeting?: AdPromotionTargetingDto;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A saved card of yours; omitted, confirm with the client secret.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

/** P87a: an organizer's Event Boost names an event, never a subject kind. */
export class AdEventBoostPurchaseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  packageId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  eventId!: string;

  @ApiProperty({ type: AdCreativeDto })
  @ValidateNested()
  @Type(() => AdCreativeDto)
  creative!: AdCreativeDto;

  @ApiPropertyOptional({ type: AdPromotionTargetingDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdPromotionTargetingDto)
  targeting?: AdPromotionTargetingDto;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A saved card of yours; omitted, confirm with the client secret.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class AdPayInvoiceDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class AdReportQueryDto {
  @ApiProperty({ format: 'date' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  from!: string;

  @ApiProperty({ format: 'date' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  to!: string;
}

/** TASK-092h · `GET /admin/ads/revenue-split`: `[from, to)`, instants. */
export class AdRevenueSplitQueryDto {
  @ApiProperty({ description: 'Inclusive lower bound, ISO-8601.' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ description: 'Exclusive upper bound, ISO-8601.' })
  @IsISO8601({ strict: true })
  to!: string;
}

export class AdServeQueryDto {
  @ApiProperty({ enum: AD_PLACEMENTS })
  @IsIn(AD_PLACEMENTS)
  placement!: AdPlacement;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The page’s own subject — never advertised on itself.',
  })
  @IsOptional()
  @IsUUID()
  pageSubjectId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The page’s category, for category targeting.',
  })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The place the page is about.' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({
    enum: FLAG_PLATFORMS,
    description: 'The client — ios and android are "mobile".',
  })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;

  @ApiPropertyOptional({ minimum: 1, maximum: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  count?: number;
}

export class AdClickDto {
  @ApiProperty({ description: 'The unit’s impressionId.' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{22}$/u)
  impressionId!: string;
}

export class AdPackagesQueryDto {
  @ApiPropertyOptional({
    description: 'ISO-3166-1 alpha-2; defaults to where the request comes from.',
  })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string;
}

/* ------------------------------------------------------------------ admin */

export class AdminCampaignListQueryDto {
  @ApiPropertyOptional({ enum: AD_CAMPAIGN_STATUSES })
  @IsOptional()
  @IsIn(AD_CAMPAIGN_STATUSES)
  status?: AdCampaignStatus;

  @ApiPropertyOptional({ enum: AD_CAMPAIGN_KINDS })
  @IsOptional()
  @IsIn(AD_CAMPAIGN_KINDS)
  kind?: AdCampaignKind;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminAdvertiserListQueryDto {
  @ApiPropertyOptional({ enum: AD_ADVERTISER_STATUSES })
  @IsOptional()
  @IsIn(AD_ADVERTISER_STATUSES)
  status?: AdAdvertiserStatus;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminReviewDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Required to reject: what the advertiser must change.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    enum: AD_REVIEW_REASONS,
    description:
      'The rule a rejection names (TASK-319). Left out, a rejection is recorded as `other`.',
  })
  @IsOptional()
  @IsIn(AD_REVIEW_REASONS)
  reason?: AdReviewReason;
}

export class AdminNoteDto {
  @ApiProperty({ maxLength: 500 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note!: string;
}

/** TASK-320 · `GET /admin/ads/invoices`. */
export class AdminInvoiceListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ enum: AD_INVOICE_STATUSES })
  @IsOptional()
  @IsIn(AD_INVOICE_STATUSES)
  status?: AdInvoiceStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** TASK-318 · `POST /admin/ads/advertisers/:businessId/credits`. */
export class AdminCreditGrantDto {
  @ApiProperty({ minimum: 1, description: 'Minor units of `currency`.' })
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;

  @ApiProperty({ example: 'USD' })
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ enum: AD_CREDIT_SOURCES })
  @IsIn(AD_CREDIT_SOURCES)
  source!: AdCreditSource;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why — kept on the ledger.' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

/** TASK-318 · `POST /admin/ads/credits/:creditId/void`. */
export class AdminCreditVoidDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class AdminQualityDto {
  @ApiProperty({ minimum: 0.001, maximum: 1 })
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1)
  quality!: number;
}

export class AdPackagePriceDto {
  @ApiPropertyOptional({ nullable: true, description: 'Null is the global price.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string | null;

  @ApiProperty()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_MINOR)
  amountMinor!: number;
}

export class AdPackageWriteDto {
  @ApiProperty()
  @IsString()
  code!: string;

  @ApiProperty({ enum: AD_PROMOTION_KINDS })
  @IsIn(AD_PROMOTION_KINDS)
  kind!: AdPromotionKind;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiProperty({ minimum: 1, maximum: 365 })
  @IsInt()
  @Min(1)
  @Max(365)
  durationDays!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiProperty({ type: [AdPackagePriceDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AdPackagePriceDto)
  prices!: AdPackagePriceDto[];
}
