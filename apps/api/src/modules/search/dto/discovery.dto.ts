/**
 * The discovery surface's request and response DTOs (`SRCH-4` · P83e).
 *
 * `search.dto.ts`' conventions, and its one structural rule: a query parameter
 * arrives as a string, so everything numeric is coerced by
 * `class-transformer` and everything repeatable is normalised by a `@Transform`
 * that wraps a scalar. A repeated parameter with **one** value arrives as a
 * string rather than an array of one — P55's finding, which nothing but a real
 * request reveals.
 */

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DISCOVERY_SHELVES,
  type DiscoveryShelfKey,
  type DiscoveryUnavailableReason,
} from '@jeiger/contracts';

/** `?shelves=recommended&shelves=popular`, or one of them, or none. */
export class DiscoveryQueryDto {
  @ApiPropertyOptional({
    isArray: true,
    enum: DISCOVERY_SHELVES,
    description: 'Which shelves to draw. Omit for every shelf, in catalogue order.',
  })
  @IsOptional()
  // One value arrives as a string, several as an array. Without this a caller
  // asking for a single shelf fails `IsArray` — the P55 trap.
  @Transform(({ value }) => (typeof value === 'string' ? [value] : value))
  @IsArray()
  @ArrayMaxSize(DISCOVERY_SHELVES.length)
  @IsIn(DISCOVERY_SHELVES, { each: true })
  shelves?: DiscoveryShelfKey[];

  @ApiPropertyOptional({
    description:
      'Items per shelf. Defaults to `search.default_result_count` and is capped at ' +
      '`search.max_result_count`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({
    description: 'Latitude the reader is browsing from. Needed by `near_you`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ description: 'Longitude the reader is browsing from.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lon?: number;
}

export class SuggestedInterestsQueryDto {
  @ApiPropertyOptional({ description: 'How many topics to suggest.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;
}

export class RelatedQueriesQueryDto {
  @ApiProperty({ description: 'The phrase to find relations for.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  q!: string;
}

/* ------------------------------------------------------------------ responses */

export class DiscoveryShelfDto {
  @ApiProperty({ enum: DISCOVERY_SHELVES })
  key!: DiscoveryShelfKey;

  /*
   * Opaque to Swagger, exactly as `SearchResponseDto.items` is: the card's
   * shape is `SearchResultCardSchema` in `@jeiger/contracts`, and a second
   * declaration of it in decorators is the copy that drifts (P51).
   */
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  items!: unknown[];

  @ApiProperty({
    nullable: true,
    enum: ['location_required'],
    description:
      'Why this shelf is empty, where the reason is not "nothing matched". `null` means it was ' +
      'drawn and an empty `items` is the whole truth.',
  })
  unavailableReason!: DiscoveryUnavailableReason | null;
}

export class DiscoveryResponseDto {
  @ApiProperty({ type: () => [DiscoveryShelfDto] })
  shelves!: DiscoveryShelfDto[];

  @ApiProperty({ description: 'The UTC day this draw is seeded by, `YYYY-MM-DD`.' })
  seedDay!: string;
}

export class SuggestedInterestDto {
  @ApiProperty() topicId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ description: 'Searchable rows carrying this topic. Never a count of people.' })
  documentCount!: number;
}

export class SuggestedInterestsResponseDto {
  @ApiProperty({ type: () => [SuggestedInterestDto] })
  interests!: SuggestedInterestDto[];
}

export class RelatedQueryDto {
  @ApiProperty() text!: string;

  @ApiProperty({
    description:
      'How far the two phrases’ result sets overlap, in (0, 1]. Not a measure of how often ' +
      'anybody searched both.',
  })
  score!: number;
}

export class RelatedQueriesResponseDto {
  @ApiProperty({ description: 'The phrase as it was normalised before being looked up.' })
  query!: string;

  @ApiProperty({ type: () => [RelatedQueryDto] })
  related!: RelatedQueryDto[];
}
