/**
 * `GET /feed/masonry` — the query, and the shape of a page.
 *
 * `class-validator` DTOs at the Nest boundary, mirroring `MasonryPageSchema` in
 * `@jeiger/contracts`. The global `ValidationPipe` runs `whitelist` and
 * `forbidNonWhitelisted`, which is what makes the query's *absences* real: a
 * caller cannot pass `region`, `latitude` or `seed`, because every one of those
 * is a server-established value and one a client could assert would be a client
 * choosing which region's feed — and which day's shuffle — to be served.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import {
  CATALOG_LOCALE_PATTERN,
  CMS_HOME_SECTION_KINDS,
  MAX_PAGE_SIZE,
  PRODUCT_CARD_ACTIONS,
  STOCK_STATUSES,
} from '@jeiger/contracts';

export class MasonryQueryDto {
  @ApiProperty({
    required: false,
    description: 'Opaque. Echo back the previous page’s `nextCursor`.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2_048)
  cursor?: string;

  @ApiProperty({
    required: false,
    minimum: 1,
    maximum: MAX_PAGE_SIZE,
    description: 'Cards to return. Defaults to `feed.page_size`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiProperty({
    required: false,
    format: 'uuid',
    description: 'Narrow to one category and every category below it.',
  })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiProperty({
    required: false,
    example: 'en',
    description:
      'P90: the language the CMS bands are written in. Falls back to the region’s default ' +
      'language, then the platform’s.',
  })
  @IsOptional()
  @IsString()
  @Matches(CATALOG_LOCALE_PATTERN)
  locale?: string;
}

class MasonryImageVariantResponse {
  @ApiProperty() name!: string;
  @ApiProperty() url!: string;
  @ApiProperty() width!: number;
  @ApiProperty() height!: number;
}

class MasonryImageResponse {
  @ApiProperty({ format: 'uuid' }) mediaId!: string;

  @ApiProperty({
    description: 'Height ÷ width. Reserve the tile from this before the image loads.',
  })
  aspect!: number;

  @ApiProperty({ type: [MasonryImageVariantResponse], description: 'Ascending by width.' })
  variants!: MasonryImageVariantResponse[];
}

class MasonryShareResponse {
  @ApiProperty({ description: 'Universal link.' }) url!: string;
  @ApiProperty({ description: 'Mobile deep link.' }) appUrl!: string;
}

class MasonryAdTrackingResponse {
  @ApiProperty({ description: '128 random bits, base64url; the unit’s click credential.' })
  impressionId!: string;
}

export class MasonryCardResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productSlug!: string;
  @ApiProperty() name!: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Integer minor units — cents, pence, yen. Never a decimal.',
  })
  priceMinor!: number | null;

  @ApiProperty({ description: 'ISO 4217.' }) currency!: string;
  @ApiProperty({ enum: STOCK_STATUSES }) stockStatus!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty() businessSlug!: string;
  @ApiProperty({ type: MasonryImageResponse }) image!: MasonryImageResponse;
  @ApiProperty({ type: MasonryShareResponse }) share!: MasonryShareResponse;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '`HOME-2`’s Visit Site. The product’s URL, or the listing’s website.',
  })
  visitUrl!: string | null;

  @ApiProperty({ description: 'Paid placement (`masonry.featured.buy`).' })
  featured!: boolean;

  @ApiProperty({
    description:
      'P79 · an advertisement (an auction winner or a Featured-masonry promotion). Label it “Sponsored”.',
  })
  sponsored!: boolean;

  @ApiPropertyOptional({
    type: MasonryAdTrackingResponse,
    description: 'Present exactly when `sponsored`: report a click with `POST /ads/clicks`.',
  })
  ad?: MasonryAdTrackingResponse;
}

class MasonryColumnsResponse {
  @ApiProperty() sm!: number;
  @ApiProperty() md!: number;
  @ApiProperty() lg!: number;
  @ApiProperty() xl!: number;
  @ApiProperty({ description: 'Minimum column width; the continuous-reflow mechanism.' })
  colMinPx!: number;
  @ApiProperty() gapPx!: number;
}

class FeedSectionItemResponse {
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) subtitle!: string | null;
  @ApiProperty({ type: String, nullable: true }) imageUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) href!: string | null;
}

class FeedSectionResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: CMS_HOME_SECTION_KINDS, description: 'P90: how a surface draws the band.' })
  kind!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) subtitle!: string | null;
  @ApiProperty({ type: String, nullable: true }) imageUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) href!: string | null;
  @ApiProperty({ description: '0 is above the grid; n is after the nth card.' })
  afterPosition!: number;
  @ApiProperty({
    type: [FeedSectionItemResponse],
    description: 'The band’s cards, editor-written.',
  })
  items!: FeedSectionItemResponse[];
}

export class MasonryPageResponse {
  @ApiProperty({ type: [MasonryCardResponse] })
  items!: MasonryCardResponse[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last page.' })
  nextCursor!: string | null;

  @ApiProperty() hasMore!: boolean;

  @ApiProperty({ type: MasonryColumnsResponse, description: '`HOME-7`’s breakpoints.' })
  columns!: MasonryColumnsResponse;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '`HOME-3`’s menu, as `can()` answers it for this caller: one `Decision` per action, keyed ' +
      `by one of ${PRODUCT_CARD_ACTIONS.join(', ')}. Ungated actions are always allowed.`,
  })
  actions!: Record<string, unknown>;

  @ApiProperty({
    type: [FeedSectionResponse],
    description:
      'CMS hero and editorial bands (P90), in `afterPosition` order. Empty when none is live.',
  })
  sections!: FeedSectionResponse[];

  @ApiProperty({ description: 'The region whose seed ordered this page.' })
  region!: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'TASK-193 (PRD §12 q1302, q1304): which of this page’s businesses can be paid for a gift. ' +
      'Absent means unknown, and Gift this is drawn as before; a present list that leaves a ' +
      'business out draws its Gift this disabled. Sent only while `gift_payable_shops` is on.',
  })
  payableBusinessIds?: string[];
}

/**
 * `GET /feed/masonry/categories` (TASK-273): the product categories at least
 * one eligible product is filed under, so a surface draws only those kinds.
 */
export class MasonryCategoriesResponse {
  @ApiProperty({ type: [String], format: 'uuid' }) categoryIds!: string[];
}
