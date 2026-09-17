/**
 * Request and response shapes for `/me/dating/*` (`DATE-2`).
 *
 * `class-validator` at the boundary for what the pipe can check, the contracts
 * schema inside the service for what it cannot (a record keyed by field key);
 * response classes so `@nestjs/swagger` has something to generate from.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  DATING_CANDIDATE_PAGE_REASONS,
  DATING_FILTER_TIERS,
  MAX_PAGE_SIZE,
  type DatingAdvancedFilters,
  type DatingFilterTier,
} from '@jeiger/contracts';

export class DatingBasicFiltersDto {
  @ApiProperty({ type: Number, nullable: true, minimum: 0, maximum: 120 })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(120)
  ageMin!: number | null;

  @ApiProperty({ type: Number, nullable: true, minimum: 0, maximum: 120 })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(120)
  ageMax!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'Kilometres. `null` means the region’s default radius.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(20_000)
  distanceKm!: number | null;

  @ApiProperty()
  @IsBoolean()
  verifiedOnly!: boolean;

  @ApiProperty({ type: [String], description: 'Option keys of the `languages` field.' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  languages!: string[];

  @ApiProperty({ description: 'At least one interest in common with you.' })
  @IsBoolean()
  similarInterests!: boolean;

  @ApiProperty({ description: 'Show people outside your filters when you run out.' })
  @IsBoolean()
  showOthersWhenExhausted!: boolean;
}

export class DatingAdvancedFiltersDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Keyed by profile-field key: option keys for a select field, `{min?, max?}` for a number field. ' +
      'Only fields the catalogue marks premium, plus `ethnicity` where it is available.',
  })
  @IsObject()
  filters!: DatingAdvancedFilters;
}

export class DatingCandidatesQueryDto {
  @ApiPropertyOptional({ description: 'From the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

/* -------------------------------------------------------------- responses */

export class DatingBasicFiltersResponse {
  @ApiProperty({ type: Number, nullable: true }) ageMin!: number | null;
  @ApiProperty({ type: Number, nullable: true }) ageMax!: number | null;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty() verifiedOnly!: boolean;
  @ApiProperty({ type: [String] }) languages!: string[];
  @ApiProperty() similarInterests!: boolean;
  @ApiProperty() showOthersWhenExhausted!: boolean;
}

export class DatingFilterOptionResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
}

export class DatingFilterFieldResponse {
  @ApiProperty() key!: string;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['single_select', 'multi_select', 'number'] })
  type!: 'single_select' | 'multi_select' | 'number';
  @ApiProperty({ enum: DATING_FILTER_TIERS }) tier!: DatingFilterTier;
  @ApiProperty({ type: String, nullable: true }) unit!: string | null;
  @ApiProperty({ type: () => [DatingFilterOptionResponse], nullable: true })
  options!: DatingFilterOptionResponse[] | null;
}

export class DatingFilterAccessResponse {
  @ApiProperty() allowed!: boolean;
  @ApiPropertyOptional({ enum: ['flag', 'geo', 'mode', 'plan', 'role', 'quota'] })
  reason?: string;
  @ApiPropertyOptional() upgradePath?: string;
}

export class DatingFiltersAccessResponse {
  @ApiProperty({ type: () => DatingFilterAccessResponse }) advanced!: DatingFilterAccessResponse;
  @ApiProperty({ type: () => DatingFilterAccessResponse }) ethnicity!: DatingFilterAccessResponse;
}

export class DatingFiltersViewResponse {
  @ApiProperty({ type: () => DatingBasicFiltersResponse }) basic!: DatingBasicFiltersResponse;
  @ApiProperty({ type: 'object', additionalProperties: true }) advanced!: DatingAdvancedFilters;
  @ApiProperty({
    type: [String],
    description: 'Your `who_i_want_to_date` answer — edited on your profile, applied here.',
  })
  seeking!: string[];
  @ApiProperty({ type: () => [DatingFilterFieldResponse] }) fields!: DatingFilterFieldResponse[];
  @ApiProperty({ type: () => DatingFiltersAccessResponse }) access!: DatingFiltersAccessResponse;
}

export class DatingCandidateResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: Number, nullable: true }) distanceKm!: number | null;
  @ApiProperty({ description: 'Outside your filters; shown because you ran out.' })
  relaxed!: boolean;
}

export class DatingCandidatePageResponse {
  @ApiProperty({ type: () => [DatingCandidateResponse] }) items!: DatingCandidateResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty({ enum: DATING_CANDIDATE_PAGE_REASONS, nullable: true })
  reason!: (typeof DATING_CANDIDATE_PAGE_REASONS)[number] | null;
}
