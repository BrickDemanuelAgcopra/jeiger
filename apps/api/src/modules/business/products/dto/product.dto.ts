/**
 * `/products` and `/businesses/:businessId/products` request and response
 * shapes (`BIZ-3`, `HOME-2`, `HOME-3`).
 *
 * The arrangement `business.dto.ts` established: `class-validator` for the
 * shape a route accepts, because the global `ValidationPipe` runs with
 * `whitelist` and `forbidNonWhitelisted` and an undeclared field is a 400
 * before any code sees it.
 *
 * **The price is `@IsInt()`, and that is the boundary that matters.** A
 * `@IsNumber()` would accept `19.99` and hand it to a `bigint` column, where
 * PostgreSQL rounds it without a word. `ProductWriteSchema` says the same thing
 * in `@jeiger/contracts` for every client that validates before sending; this
 * is the copy the server does not trust them for. CLAUDE.md, "float money".
 *
 * Lengths here are **ceilings against a scripted write**, not the product rule:
 * the rule is `product.name_max_length` and friends, resolved per market by
 * `ConfigStore` inside `ProductService`. A DTO cannot read config, and one that
 * hard-coded the number would be what an administrator's change silently failed
 * to affect.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

import { QueryArray } from '../../../../common/decorators/query-array.decorator.js';
import { PublicPermitResponse } from './product-permit.dto.js';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  PRODUCT_ACTION_TYPES,
  PRODUCT_PRICE_TYPES,
  PRODUCT_SPEC_INPUTS,
  PRODUCT_STATUSES,
  PRODUCT_TYPE_KINDS,
  PRODUCT_TYPE_STATUSES,
  PRODUCT_UNIT_DECIMALS,
  PRODUCT_UNIT_VALUE_MAX,
  PRODUCT_UNITS,
  PRODUCT_VIEWER_STATE_MAX_IDS,
  RATING_CEILING,
  RATING_FLOOR,
  STOCK_STATUSES,
  VARIANT_AXIS_NAME_MAX,
  VARIANT_COMBINATIONS_MAX,
  VARIANT_OPTION_VALUE_MAX,
  VARIANT_SKU_MAX,
  VENUE_KINDS,
  type ProductActionType,
  type ProductPriceType,
  type ProductSpecInput,
  type ProductSpecValue,
  type ProductStatus,
  type ProductTypeKind,
  type ProductTypeStatus,
  type ProductUnit,
  type StockStatus,
  type VenueKind,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class ProductParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;
}

/** TASK-294 · `PUT /products/:productId/wishlist?variantId=` — the combination wished for. */
export class ProductWishQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'An active option of the product ("Navy / M"); sold out or not.',
  })
  @IsOptional()
  @IsUUID('4')
  variantId?: string;
}

export class BusinessProductParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;
}

export class BusinessScopeParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;
}

/* ------------------------------------------------------------------ writes */

/**
 * Creating a product (`BIZ-3`).
 *
 * **`featured` and `status` are absent, deliberately.** One is an entitlement a
 * plan sells (`masonry.featured.buy`) and the other is a moderation decision;
 * each has its own route with its own gate. A field for either here would be
 * that gate with nothing behind it — the argument `UpdateBusinessDto` makes
 * about `name`.
 *
 * **This is the base and the edit is the subclass**, not the other way round.
 * `class-validator` accumulates metadata down the prototype chain, so a
 * subclass can *loosen* an inherited rule by adding `@IsOptional()` but cannot
 * tighten one by leaving it off — an `@IsOptional()` on the base would still
 * apply. Deriving `CreateProductDto` from a fully-optional base would therefore
 * make `name` optional on create, silently. The arrangement
 * `TopicCreateDto`/`TopicUpdateDto` already uses, for the same reason.
 */
/** TASK-293 · an amount and a unit: "155 g", "1 kg", "100 ml", "6 ct". */
export class ProductUnitQuantityDto {
  @ApiProperty({ minimum: 0.001, maximum: PRODUCT_UNIT_VALUE_MAX })
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: PRODUCT_UNIT_DECIMALS })
  @Min(0.001)
  @Max(PRODUCT_UNIT_VALUE_MAX)
  value!: number;

  @ApiProperty({ enum: PRODUCT_UNITS })
  @IsIn(PRODUCT_UNITS)
  unit!: ProductUnit;
}

/**
 * TASK-293 (`BIZ-12` B) · "Contains" and "Price per", Google's
 * `unit_pricing_measure` and `unit_pricing_base_measure`. Both units of one
 * family; mixing them is a 422 `unit_family_mismatch` from `ProductTypeService`.
 */
export class ProductUnitPricingDto {
  @ApiProperty({ type: ProductUnitQuantityDto, description: 'How much one item holds.' })
  @IsObject()
  @ValidateNested()
  @Type(() => ProductUnitQuantityDto)
  measure!: ProductUnitQuantityDto;

  @ApiProperty({ type: ProductUnitQuantityDto, description: 'The amount the price is quoted per.' })
  @IsObject()
  @ValidateNested()
  @Type(() => ProductUnitQuantityDto)
  base!: ProductUnitQuantityDto;
}

/**
 * TASK-296 (`BIZ-12` E) · a service's duration and price type, Reserve with
 * Google's duration (EXACT / RANGE) and price interpretation. Only the shape
 * is checked here; the bounds (5–1440 minutes), the longer end, and a range's
 * maximum against the price are `validateServiceTerms`, a 422
 * `service_terms_invalid` at `serviceTerms.<field>` from `ProductTypeService`.
 */
export class ProductServiceTermsDto {
  @ApiProperty({ minimum: 5, maximum: 1440, description: 'Minutes.' })
  @IsInt()
  durationMinutes!: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: '"Up to", for a duration range (30–60 min); at least `durationMinutes`.',
  })
  @IsOptional()
  @IsInt()
  durationMaxMinutes?: number | null;

  @ApiProperty({ enum: PRODUCT_PRICE_TYPES })
  @IsIn(PRODUCT_PRICE_TYPES)
  priceType!: ProductPriceType;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'The top of a `range`, integer minor units, at or above the price; else null.',
  })
  @IsOptional()
  @IsInt()
  priceMaxMinor?: number | null;
}

/** TASK-296 · where a service's Book goes (the public read only). */
export class ProductBookingResponse {
  @ApiProperty({
    description:
      'The listing declares the `appointments` attribute — its own Book button’s rule. The ' +
      'book page asks the business’s appointment mode as the second gate.',
  })
  takesAppointments!: boolean;
  @ApiProperty({ description: 'For `/biz/:slug/book`.' }) businessSlug!: string;
}

/** TASK-294 · one choice on a variant axis, with an optional photo of this product's. */
export class ProductVariantOptionDto {
  @ApiProperty({ maxLength: VARIANT_OPTION_VALUE_MAX, example: 'Navy' })
  @IsString()
  @Length(1, VARIANT_OPTION_VALUE_MAX)
  value!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  imageId?: string | null;
}

/**
 * TASK-294 · one variant axis ("Color Family", "Size"). The DTO bounds the
 * size of a request; the rules a person reads — at most two axes (422
 * `too_many_variant_axes`), 30 options, no value twice — are
 * `ProductVariantService`'s (422 `variant_invalid`).
 */
export class ProductVariantAxisDto {
  @ApiProperty({ maxLength: VARIANT_AXIS_NAME_MAX, example: 'Color Family' })
  @IsString()
  @Length(1, VARIANT_AXIS_NAME_MAX)
  name!: string;

  @ApiProperty({ type: [ProductVariantOptionDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantOptionDto)
  options!: ProductVariantOptionDto[];
}

/** TASK-294 · one combination's price, stock, SKU and photo, named by its options. */
export class ProductVariantWriteDto {
  @ApiProperty({ type: [String], example: ['Navy', 'M'], description: 'One value per axis.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsString({ each: true })
  options!: string[];

  @ApiPropertyOptional({ maxLength: VARIANT_SKU_MAX, nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Length(0, VARIANT_SKU_MAX)
  sku?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Integer minor units.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  priceMinor?: number | null;

  @ApiPropertyOptional({ enum: STOCK_STATUSES })
  @IsOptional()
  @IsIn(STOCK_STATUSES)
  stockStatus?: StockStatus;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID('4')
  imageId?: string | null;
}

/** TASK-294 · a combination on a product read. */
export class ProductVariantResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: [String] }) options!: string[];
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Integer minor units.' })
  priceMinor!: number | null;
  @ApiProperty({ enum: STOCK_STATUSES }) stockStatus!: StockStatus;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) imageId!: string | null;
}

export class CreateProductDto {
  @ApiProperty({ maxLength: 2_000 })
  @IsString()
  @Length(1, 2_000)
  name!: string;

  @ApiPropertyOptional({ maxLength: 20_000, nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, 20_000)
  description?: string | null;

  @ApiPropertyOptional({
    description:
      'Integer minor units of `currency` — 1999 for $19.99. A fractional value is a 400, never a rounded row.',
    minimum: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  priceMinor?: number | null;

  @ApiPropertyOptional({ example: 'USD', pattern: '^[A-Z]{3}$' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/u, { message: 'currency must be a three-letter ISO 4217 code' })
  currency?: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string | null;

  @ApiPropertyOptional({ type: [String], description: 'Free text the Theme search matches on.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Length(1, 60, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Media ids owned by this product, in card order.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  images?: string[];

  @ApiPropertyOptional({ enum: STOCK_STATUSES })
  @IsOptional()
  @IsIn(STOCK_STATUSES)
  stockStatus?: StockStatus;

  @ApiPropertyOptional({
    maxLength: 500,
    nullable: true,
    description: 'Visit Site target, moderated against `product.url_policy`.',
  })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @Length(1, 500)
  url?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'TASK-292: one of the product types offered for the category (`GET /product-types`). ' +
      'Null clears it and its specifications.',
  })
  @IsOptional()
  @IsUUID('4')
  productTypeId?: string | null;

  /*
   * A record whose values are text, numbers, booleans, lists or `{ amount,
   * unit }`: `@IsObject()` here and `ProductSpecValuesSchema` plus
   * `validateSpecValues` in `ProductTypeService` — the `business.dto.ts`
   * arrangement for a nested structure.
   */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'TASK-292: the type’s answers, field key to value; replaces the whole set. A bad ' +
      'value is a 422 `spec_invalid` at `specs.<key>`.',
  })
  @IsOptional()
  @IsObject()
  specs?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: ProductUnitPricingDto,
    nullable: true,
    description: 'TASK-293: the unit price inputs; null removes them.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductUnitPricingDto)
  unitPricing?: ProductUnitPricingDto | null;

  @ApiPropertyOptional({
    type: [ProductVariantAxisDto],
    nullable: true,
    description:
      'TASK-294: at most two axes (a third is 422 `too_many_variant_axes`); `[]` or null ' +
      'removes the variants. A combination whose option leaves an axis is archived.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantAxisDto)
  variantAxes?: ProductVariantAxisDto[] | null;

  @ApiPropertyOptional({
    type: [ProductVariantWriteDto],
    description:
      'TASK-294: the combinations to price; one left out keeps what it had. With variants the ' +
      "product's price is the lowest active one's and its stock follows theirs.",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(VARIANT_COMBINATIONS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantWriteDto)
  variants?: ProductVariantWriteDto[];

  @ApiPropertyOptional({
    type: ProductServiceTermsDto,
    nullable: true,
    description:
      'TASK-296: a service’s duration and price type; null removes them. Only a service-kind ' +
      'type takes them; a service takes no `unitPricing` (422 `not_for_services`).',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductServiceTermsDto)
  serviceTerms?: ProductServiceTermsDto | null;
}

/** Editing one. Every field optional, because a product is edited a field at a time. */
export class UpdateProductDto extends CreateProductDto {
  @ApiPropertyOptional({ maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  declare name: string;
}

/** `PUT`/`DELETE /businesses/:businessId/products/:productId/featured`. */
export class SetProductStatusDto {
  @ApiProperty({ enum: ['draft', 'active', 'archived'] })
  @IsIn(['draft', 'active', 'archived'])
  status!: Extract<ProductStatus, 'draft' | 'active' | 'archived'>;
}

/** The §40 Products queue's decision. */
export class DecideProductDto {
  @ApiProperty({ enum: ['active', 'rejected'] })
  @IsIn(['active', 'rejected'])
  status!: Extract<ProductStatus, 'active' | 'rejected'>;

  @ApiPropertyOptional({
    maxLength: 1_000,
    description: 'Shown to the owner. Required in practice for a rejection.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 1_000)
  note?: string;
}

/**
 * One card action (`HOME-3`).
 *
 * `rating` is validated here only against the bounds no configured scale can
 * leave (`RATING_FLOOR`…`RATING_CEILING`); the scale itself is
 * `review.rating_scale_max`, which the review write checks (q1292). It is
 * *paired* with `rate` by `ProductActionSchema` in the controller — the pairing
 * is a refinement, which `class-validator` has no clean way to state and which
 * every client already validates against the shared schema.
 */
export class ProductActionDto {
  @ApiProperty({ enum: PRODUCT_ACTION_TYPES })
  @IsIn(PRODUCT_ACTION_TYPES)
  type!: ProductActionType;

  @ApiPropertyOptional({ minimum: RATING_FLOOR, maximum: RATING_CEILING })
  @IsOptional()
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  rating?: number;
}

/** `PUT /products/:id/rating` — the scale is `review.rating_scale_max`, checked by the write. */
export class ProductRatingDto {
  @ApiProperty({
    minimum: RATING_FLOOR,
    maximum: RATING_CEILING,
    description: 'Whole stars, 1 to `review.rating_scale_max`.',
  })
  @IsInt()
  @Min(RATING_FLOOR)
  @Max(RATING_CEILING)
  rating!: number;
}

/* ----------------------------------------------------------------- queries */

/** `GET /products/viewer-state` — a feed page of ids, at most one page's worth. */
export class ProductViewerStateQueryDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description: `Repeated or comma-separated; at most ${PRODUCT_VIEWER_STATE_MAX_IDS}.`,
  })
  @QueryArray()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PRODUCT_VIEWER_STATE_MAX_IDS)
  @IsUUID('4', { each: true })
  ids!: string[];
}

/** `GET /products/search` — `BIZ-3`'s Theme search, `EVT-5`'s picker. */
export class ProductSearchQueryDto {
  @ApiPropertyOptional({ description: 'Matches the name, the description or a tag.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Repeated (`?tags=a&tags=b`) or comma-separated (`?tags=a,b`).',
  })
  @IsOptional()
  /*
   * A query string has no arrays, and `?tags=espresso` arrives as a *string* —
   * so `@IsArray()` alone rejects every single-tag search, which is the common
   * one. Shared with `/search` (P21), where the same trap applies to seven
   * filters.
   */
  @QueryArray()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @Length(1, 60, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  featuredOnly?: boolean;

  @ApiPropertyOptional({ default: 24, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** The dashboard and §40 catalogue listing. */
export class ProductListQueryDto {
  @ApiPropertyOptional({ enum: PRODUCT_STATUSES })
  @IsOptional()
  @IsIn(PRODUCT_STATUSES)
  status?: ProductStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  businessId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ description: 'Case-insensitive substring on the name.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  q?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/* --------------------------------------------------------------- responses */

/**
 * `HOME-6`'s tap totals: how many times each action was pressed, not how many
 * people hold a like or a Wishlist entry now — those are the product view's
 * `likeCount` and `wishlistCount` (q1292).
 */
export class ProductStatsResponse {
  @ApiProperty() productId!: string;
  @ApiProperty({ description: 'Like taps (an un-like does not subtract).' })
  likes!: number;
  @ApiProperty({ description: 'Wishlist taps (a removal does not subtract).' })
  wishlists!: number;
  @ApiProperty() rates!: number;
  @ApiProperty() gifts!: number;
  @ApiProperty() createEvents!: number;
  @ApiProperty() shares!: number;
  @ApiProperty() visits!: number;
  @ApiProperty({ nullable: true }) lastAggregatedAt!: string | null;
}

/** One answered specification on a product read (TASK-292). */
export class ProductSpecResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: PRODUCT_SPEC_INPUTS }) input!: ProductSpecInput;
  @ApiProperty({
    description:
      'The stored answer: text, a number, yes/no, a list of choices or `{ amount, unit }`.',
    oneOf: [
      { type: 'string' },
      { type: 'number' },
      { type: 'boolean' },
      { type: 'array', items: { type: 'string' } },
      { type: 'object', additionalProperties: true },
    ],
  })
  value!: ProductSpecValue;
  @ApiProperty({ type: [String], description: 'A select’s option labels; empty otherwise.' })
  valueLabels!: string[];
}

export class ProductSpecOptionResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
}

export class ProductSpecFieldResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: PRODUCT_SPEC_INPUTS }) input!: ProductSpecInput;
  @ApiProperty({ type: [String] }) units!: string[];
  @ApiProperty({ type: [ProductSpecOptionResponse] }) options!: ProductSpecOptionResponse[];
  @ApiProperty() allowCustom!: boolean;
  @ApiProperty({ description: 'Checked when the product is published.' }) required!: boolean;
  @ApiProperty() position!: number;
}

export class ProductTypeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ type: String, nullable: true }) path!: string | null;
  @ApiProperty({ enum: PRODUCT_TYPE_KINDS }) kind!: ProductTypeKind;
  @ApiProperty({ type: [String] }) suggestedAxes!: string[];
  @ApiProperty({ enum: PRODUCT_TYPE_STATUSES }) status!: ProductTypeStatus;
  @ApiProperty() position!: number;
  @ApiProperty({ type: [String], format: 'uuid' }) categoryIds!: string[];
  @ApiProperty({ type: [ProductSpecFieldResponse] }) fields!: ProductSpecFieldResponse[];
}

export class ProductTypePageResponse {
  @ApiProperty({ type: [ProductTypeResponse] }) items!: ProductTypeResponse[];
}

/** `GET /product-types?categoryId=`. */
export class ProductTypeQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The types offered for this category or its root. Absent: every active type.',
  })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;
}

export class ProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() businessId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ nullable: true, description: 'Integer minor units.' })
  priceMinor!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) categoryId!: string | null;
  @ApiProperty({ type: [String] }) tags!: string[];
  @ApiProperty({ type: [String] }) images!: string[];
  @ApiProperty({ enum: STOCK_STATUSES }) stockStatus!: StockStatus;
  @ApiProperty({ nullable: true }) url!: string | null;
  @ApiProperty() featured!: boolean;
  @ApiProperty({ enum: PRODUCT_STATUSES }) status!: ProductStatus;
  @ApiProperty({ nullable: true }) moderationNote!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'TASK-292. On a single product’s read only.',
  })
  productTypeId?: string | null;
  @ApiPropertyOptional({
    type: () => [ProductSpecResponse],
    description: 'TASK-292: the answered specifications, in field order. Single reads only.',
  })
  specs?: ProductSpecResponse[];
  @ApiPropertyOptional({
    type: ProductUnitPricingDto,
    nullable: true,
    description: 'TASK-293: the unit price inputs; the unit price is computed from them.',
  })
  unitPricing?: ProductUnitPricingDto | null;
  @ApiPropertyOptional({
    type: () => [ProductVariantAxisDto],
    description: 'TASK-294: the variant axes (at most two). Single reads only.',
  })
  variantAxes?: ProductVariantAxisDto[];
  @ApiPropertyOptional({
    type: () => [ProductVariantResponse],
    description:
      'TASK-294: the active combinations, in picker order. With any, `priceMinor` is the ' +
      'lowest priced one ("from") and `stockStatus` is available while one is. Single reads only.',
  })
  variants?: ProductVariantResponse[];
  @ApiPropertyOptional({
    type: ProductServiceTermsDto,
    nullable: true,
    description:
      'TASK-296: a service’s duration and price type; null otherwise. Single reads only.',
  })
  serviceTerms?: ProductServiceTermsDto | null;
}

/**
 * `GET /products/:id` — the product, the people counts, and the signed-in
 * viewer's own state (q1292). A visitor gets no viewer fields.
 */
export class ProductViewResponse extends ProductResponse {
  @ApiProperty({ description: 'People who like it — not taps.' }) likeCount!: number;
  @ApiProperty({ description: 'People with it in their Wishlist — not taps.' })
  wishlistCount!: number;
  @ApiProperty({ description: '`review.rating_scale_max`.' }) ratingScaleMax!: number;
  @ApiPropertyOptional({ description: 'Signed in only.' }) liked?: boolean;
  @ApiPropertyOptional({ description: 'Signed in only.' }) wished?: boolean;
  @ApiPropertyOptional({ nullable: true, description: 'Signed in only; null until rated.' })
  myRating?: number | null;
  @ApiPropertyOptional({
    enum: VENUE_KINDS,
    description: 'TASK-251b: the listing is a venue — hospitality or sport. Absent otherwise.',
  })
  venueKind?: VenueKind;
  @ApiPropertyOptional({
    type: () => [PublicPermitResponse],
    description:
      'TASK-295: the approved, unexpired permits its type lists (seller and product level) — ' +
      'kind, number and issuer, never a proof.',
  })
  permits?: PublicPermitResponse[];
  @ApiPropertyOptional({
    type: () => ProductBookingResponse,
    description: 'TASK-296: for a service, where Book goes. Absent otherwise.',
  })
  booking?: ProductBookingResponse;
}

export class ProductLikeResponse {
  @ApiProperty() liked!: boolean;
  @ApiProperty({ description: 'People who like it.' }) likeCount!: number;
}

export class ProductWishlistResponse {
  @ApiProperty() wished!: boolean;
  @ApiProperty({ description: 'People with it in their Wishlist.' }) wishlistCount!: number;
}

export class ProductRatingResponse {
  @ApiProperty() myRating!: number;
}

export class ProductViewerStateResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() liked!: boolean;
  @ApiProperty() wished!: boolean;
  @ApiProperty({ type: Number, nullable: true }) myRating!: number | null;
}

export class ProductViewerStatePageResponse {
  @ApiProperty({ type: [ProductViewerStateResponse] }) items!: ProductViewerStateResponse[];
  @ApiProperty({ description: '`review.rating_scale_max`.' }) ratingScaleMax!: number;
}

/** The masonry card and one Theme-search hit. */
export class ProductSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) priceMinor!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) imageId!: string | null;
  @ApiProperty({ enum: STOCK_STATUSES }) stockStatus!: StockStatus;
  @ApiProperty() featured!: boolean;
  @ApiPropertyOptional({
    type: ProductUnitPricingDto,
    nullable: true,
    description: 'TASK-293: present when the product states a unit price.',
  })
  unitPricing?: ProductUnitPricingDto | null;
  @ApiPropertyOptional({
    description: 'TASK-294: sold in variants; `priceMinor` is then the "from" price.',
  })
  hasVariants?: boolean;
  @ApiPropertyOptional({
    type: ProductServiceTermsDto,
    nullable: true,
    description: 'TASK-296: present for a service, so a card shows "from ₱X" or a range.',
  })
  serviceTerms?: ProductServiceTermsDto | null;
}

export class ProductSearchResponse {
  @ApiProperty({ type: [ProductSummaryResponse] }) items!: ProductSummaryResponse[];
  @ApiProperty() hasMore!: boolean;
}

export class ProductPageResponse {
  @ApiProperty({ type: [ProductResponse] }) items!: ProductResponse[];
  @ApiProperty() total!: number;
}

export class ProductActionResponse {
  @ApiProperty() recorded!: boolean;
  @ApiProperty({ enum: PRODUCT_ACTION_TYPES }) type!: ProductActionType;
  @ApiPropertyOptional({ description: 'The Visit Site target. Present only for a `visit`.' })
  url?: string;
}
