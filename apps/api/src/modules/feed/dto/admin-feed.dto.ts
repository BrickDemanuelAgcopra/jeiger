/**
 * `/admin/feed/rules` — feature map §40's *Home Feed ├ Masonry Rules*, and
 * *Featured Products* beside it (`HOME-7`).
 *
 * Every writable field is optional and none is nullable: a `PUT` names what it
 * changes, and there is no way to *clear* a rule, because a feed with no
 * featured ratio or no column ladder is not a state the renderer can be in. An
 * operator who wants the catalogue's value back deletes the override through
 * `/admin/config`, which is the surface that owns "unset".
 *
 * The nested objects are validated with `@ValidateNested` **and** `@Type`,
 * without which `class-transformer` hands the validator a plain object and
 * every constraint inside silently passes — the failure `class-validator`
 * gives no warning about, and the reason `whitelist` alone is not enough here.
 */

import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CARD_ACTION_COLUMNS,
  MASONRY_WEIGHT_NAMES,
  MAX_PAGE_SIZE,
  PRODUCT_STATUSES,
  type CardActionColumn,
} from '@jeiger/contracts';

/** The five weights of PDD §7's formula. All five required when the object is present. */
export class MasonryWeightsDto {
  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  featured!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  freshness!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  proximity!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  imageQuality!: number;

  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  engagement!: number;
}

export class MasonryColumnsDto {
  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  sm!: number;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  md!: number;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  lg!: number;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  xl!: number;

  @ApiProperty({ minimum: 80, maximum: 1_000 })
  @IsInt()
  @Min(80)
  @Max(1_000)
  colMinPx!: number;

  @ApiProperty({ minimum: 0, maximum: 200 })
  @IsInt()
  @Min(0)
  @Max(200)
  gapPx!: number;
}

export class UpdateFeedRulesDto {
  @ApiProperty({
    required: false,
    type: MasonryWeightsDto,
    description: `The five terms of PDD §7's formula: ${MASONRY_WEIGHT_NAMES.join(', ')}. Each is normalised to 0–1 before weighting, so only the ratios between these numbers change the order.`,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => MasonryWeightsDto)
  weights?: MasonryWeightsDto;

  @ApiProperty({
    required: false,
    minimum: 1,
    description: '`masonry_featured_ratio`: one featured card in every N. PDD §21’s "1 in 6".',
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  featuredRatio?: number;

  @ApiProperty({ required: false, minimum: 1, maximum: 8_760 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8_760)
  freshnessHalfLifeHours?: number;

  @ApiProperty({ required: false, minimum: 0, maximum: 20_037 })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(20_037)
  proximityRadiusKm?: number;

  @ApiProperty({ required: false, minimum: 1, maximum: 8_760 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8_760)
  seedRotationHours?: number;

  @ApiProperty({ required: false, type: MasonryColumnsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => MasonryColumnsDto)
  columns?: MasonryColumnsDto;

  @ApiProperty({ required: false, minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number;

  @ApiProperty({ required: false, minimum: 1, maximum: 10_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  maxRankedItems?: number;

  @ApiProperty({ required: false, minimum: 1, maximum: 86_400 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(86_400)
  orderCacheSeconds?: number;
}

/**
 * Which region's rules to read or write.
 *
 * Present on both the `GET` and the `PUT`, because five of the nine keys are
 * `region`-scoped and a console that could only see the global values would be
 * showing an operator numbers their own market is not using. Absent means
 * global.
 */
export class FeedRulesScopeDto {
  @ApiProperty({
    required: false,
    description: 'ISO-3166-1 alpha-2. Absent reads and writes the global scope.',
    example: 'US',
  })
  @IsOptional()
  @Type(() => String)
  region?: string;
}

export class FeaturedProductsQueryDto {
  @ApiProperty({
    required: false,
    format: 'uuid',
    description: 'One business’s featured products.',
  })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  @ApiProperty({ required: false, minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiProperty({ required: false, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class FeedRulesResponse {
  @ApiProperty({ type: MasonryWeightsDto }) weights!: MasonryWeightsDto;
  @ApiProperty() featuredRatio!: number;
  @ApiProperty() freshnessHalfLifeHours!: number;
  @ApiProperty() proximityRadiusKm!: number;
  @ApiProperty() seedRotationHours!: number;
  @ApiProperty({ type: MasonryColumnsDto }) columns!: MasonryColumnsDto;
  @ApiProperty() pageSize!: number;
  @ApiProperty() maxRankedItems!: number;
  @ApiProperty() orderCacheSeconds!: number;

  @ApiProperty({
    description:
      'Seconds until a change is visible in every region’s feed: cached orderings are not swept, ' +
      'they expire. Equal to `orderCacheSeconds` after a write.',
  })
  takesEffectWithinSeconds!: number;
}

export class FeaturedProductResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty({ type: Number, nullable: true }) priceMinor!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class FeaturedProductsResponse {
  @ApiProperty({ type: [FeaturedProductResponse] })
  items!: FeaturedProductResponse[];

  @ApiProperty() total!: number;
}

/*
 * ---------------------------------------------------------------------------
 * Card actions — `HOME-6`, feature map §40 *Home Feed ├ Card Actions*
 * ---------------------------------------------------------------------------
 */

export class CardActionsQueryDto {
  @ApiProperty({
    required: false,
    enum: CARD_ACTION_COLUMNS,
    default: 'likes',
    description: 'Which counter orders the leaderboard.',
  })
  @IsOptional()
  @IsIn(CARD_ACTION_COLUMNS)
  sortBy?: CardActionColumn;

  @ApiProperty({ required: false, minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

export class CardActionTotalsResponse {
  @ApiProperty() likes!: number;
  @ApiProperty() wishlists!: number;
  @ApiProperty() rates!: number;

  @ApiProperty({
    description:
      'Structurally zero until P76: `POST /products/:id/actions` refuses `gift` by name rather ' +
      'than logging it, because a counter for a gift nobody can pay for is a number that means ' +
      'nothing. Carried so the console can say so.',
  })
  gifts!: number;

  @ApiProperty() createEvents!: number;
  @ApiProperty() shares!: number;
  @ApiProperty() visits!: number;

  @ApiProperty({ description: 'Products with a `product_stats` row — the roll-up has run.' })
  products!: number;
}

export class CardActionProductResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: string;
  @ApiProperty() featured!: boolean;
  @ApiProperty() likes!: number;
  @ApiProperty() wishlists!: number;
  @ApiProperty() rates!: number;
  @ApiProperty() gifts!: number;
  @ApiProperty() createEvents!: number;
  @ApiProperty() shares!: number;
  @ApiProperty() visits!: number;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Null until the debounced roll-up has run: "zero" and "not yet counted" differ.',
  })
  lastAggregatedAt!: string | null;
}

export class CardActionsResponse {
  @ApiProperty({ type: CardActionTotalsResponse }) totals!: CardActionTotalsResponse;
  @ApiProperty({ enum: CARD_ACTION_COLUMNS }) sortedBy!: CardActionColumn;
  @ApiProperty({ type: [CardActionProductResponse] }) items!: CardActionProductResponse[];
}
