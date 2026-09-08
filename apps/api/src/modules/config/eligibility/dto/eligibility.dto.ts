/**
 * `/admin/eligibility-rules` request and response shapes (`AUTH-7`).
 *
 * `class-validator` at the boundary checking the envelope, and the shared zod
 * schema (`EligibilityRuleInputSchema`) checking the parts that are a *rule* —
 * "a floor may not exceed a ceiling" is a cross-field invariant no decorator
 * expresses, and it has to be identical in the API and in the console that
 * previews a rule before saving it. The same division of labour
 * `SetConfigValueDto` makes.
 */

import { FEATURE_KEYS, ELIGIBILITY_EFFECTS, type EligibilityEffect } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class EligibilityRuleIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;
}

export class EligibilityRuleBodyDto {
  @ApiProperty({
    type: [String],
    enum: FEATURE_KEYS,
    description: 'Every capability this rule governs.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FEATURE_KEYS.length)
  @IsIn(FEATURE_KEYS, { each: true })
  featureKeys!: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'ISO-3166-1 alpha-2. Empty means every country.',
    example: ['DE', 'FR'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(250)
  @IsString({ each: true })
  @Matches(/^[A-Za-z]{2}$/u, { each: true, message: 'countries must be ISO-3166-1 alpha-2 codes' })
  countries?: string[];

  @ApiPropertyOptional({ description: 'Inclusive floor of the age band this rule applies to.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  minAgeYears?: number | null;

  @ApiPropertyOptional({ description: 'Inclusive ceiling of the age band this rule applies to.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  maxAgeYears?: number | null;

  @ApiProperty({ enum: ELIGIBILITY_EFFECTS })
  @IsIn(ELIGIBILITY_EFFECTS)
  effect!: EligibilityEffect;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: 'Why this rule exists. Copied into every audit row.' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  note?: string | null;
}

/** One rule, as returned. */
export class EligibilityRuleResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: [String] }) featureKeys!: string[];
  @ApiProperty({ type: [String] }) countries!: string[];
  @ApiProperty({ nullable: true }) minAgeYears!: number | null;
  @ApiProperty({ nullable: true }) maxAgeYears!: number | null;
  @ApiProperty({ enum: ELIGIBILITY_EFFECTS }) effect!: EligibilityEffect;
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) updatedBy!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
