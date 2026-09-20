/**
 * Request shapes for `PAGE-1`'s routes (P82). class-validator for the global
 * `ValidationPipe` (whitelist, forbid unknown) and the OpenAPI document; the
 * cross-field rules — a `before` needing an `after`, an expiry after the
 * instant it goes live, a CTA naming a promotable action — live in
 * `@jeiger/contracts` and are applied by the services, which is where a
 * structured refusal is built.
 */

import {
  BUSINESS_POST_KINDS,
  BUSINESS_POST_REVIEW_STATUSES,
  BUSINESS_POST_STATUSES,
  BUSINESS_ACTIONS,
  PORTFOLIO_ITEM_ROLES,
  SPONSOR_STATUSES,
  type BusinessAction,
  type BusinessPostKind,
  type BusinessPostReviewStatus,
  type BusinessPostStatus,
  type PortfolioItemRole,
  type SponsorStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** Integer minor units, the same ceiling the services DTO uses. */
const MAX_MINOR = 1_000_000_000_000;

/* ------------------------------------------------------------------ paging */

export class PageQueryDto {
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* --------------------------------------------------------------- the CTA */

export class CustomCtaDto {
  @ApiProperty({ enum: BUSINESS_ACTIONS })
  @IsIn(BUSINESS_ACTIONS)
  action!: BusinessAction;

  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label!: string;
}

/* ------------------------------------------------------------ the listing */

/** `PATCH /businesses/:businessId/page` — the `branding` upgrades. */
export class PageBrandingDto {
  @ApiPropertyOptional({ nullable: true, description: 'A `media` item owned by this listing.' })
  @IsOptional()
  @IsUUID()
  logoMediaId?: string | null;

  @ApiPropertyOptional({ type: CustomCtaDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomCtaDto)
  cta?: CustomCtaDto | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 30,
    description: 'The slideshow, in order. Every id must be a photo of this listing.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsUUID('4', { each: true })
  slideshowMediaIds?: string[];
}

/* ---------------------------------------------------------------- posts */

export class PostWriteDto {
  @ApiProperty({ enum: BUSINESS_POST_KINDS })
  @IsIn(BUSINESS_POST_KINDS)
  kind!: BusinessPostKind;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiPropertyOptional({ maxLength: 5000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(5_000)
  body?: string | null;

  @ApiPropertyOptional({ type: [String], maxItems: 20 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  mediaIds?: string[];

  @ApiPropertyOptional({ type: CustomCtaDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomCtaDto)
  cta?: CustomCtaDto | null;

  @ApiPropertyOptional({ nullable: true, description: 'What a `new_product` post is about.' })
  @IsOptional()
  @IsUUID()
  productId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Absent saves a draft. An instant already past publishes now.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  publishAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;

  @ApiPropertyOptional({
    default: false,
    description: 'Tell the accounts that follow this listing. Bounded by config, never per send.',
  })
  @IsOptional()
  @IsBoolean()
  promoteFollowers?: boolean;
}

export class PostListQueryDto extends PageQueryDto {
  /**
   * A repeated query parameter arrives as a **string** when there is one of it,
   * so an array field needs the `@Transform` that wraps a scalar — the fact
   * P55's first real run found.
   */
  @ApiPropertyOptional({ enum: BUSINESS_POST_STATUSES, isArray: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(BUSINESS_POST_STATUSES, { each: true })
  status?: BusinessPostStatus[];
}

export class PostReviewDto {
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected'])
  decision!: 'approved' | 'rejected';

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class PostReviewQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: BUSINESS_POST_REVIEW_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(BUSINESS_POST_REVIEW_STATUSES)
  reviewStatus?: BusinessPostReviewStatus;
}

export class PostRemoveDto {
  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

/* ------------------------------------------------------------- portfolio */

export class AlbumItemDto {
  @ApiProperty()
  @IsUUID()
  mediaId!: string;

  @ApiProperty({ enum: PORTFOLIO_ITEM_ROLES, default: 'photo' })
  @IsIn(PORTFOLIO_ITEM_ROLES)
  role!: PortfolioItemRole;

  @ApiPropertyOptional({ maxLength: 280, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(280)
  caption?: string | null;
}

export class AlbumWriteDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiPropertyOptional({ maxLength: 5000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(5_000)
  description?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_MINOR, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  costMinMinor?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_MINOR, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  costMaxMinor?: number | null;

  @ApiPropertyOptional({ maxLength: 3, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  costCurrency?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 3650, nullable: true })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  timelineDays?: number | null;

  @ApiPropertyOptional({ type: CustomCtaDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomCtaDto)
  cta?: CustomCtaDto | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 10,
    description: '`business.portfolio_labels` ships empty, so this ships empty too.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  labels?: string[];

  @ApiProperty({ type: [AlbumItemDto] })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AlbumItemDto)
  items!: AlbumItemDto[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}

export class ReorderDto {
  @ApiProperty({ type: [String], description: 'Every id of this page, exactly once.' })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  ids!: string[];
}

/* -------------------------------------------------------------- sponsors */

export class SponsorWriteDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty()
  @IsUUID()
  logoMediaId!: string;

  @ApiPropertyOptional({ maxLength: 2048, nullable: true })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(2_048)
  url?: string | null;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  description?: string | null;
}

export class SponsorDecisionDto {
  @ApiProperty({ enum: SPONSOR_STATUSES })
  @IsIn(SPONSOR_STATUSES)
  status!: SponsorStatus;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class SponsorQueueQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: SPONSOR_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(SPONSOR_STATUSES)
  status?: SponsorStatus;
}
