/**
 * DTOs for the experiment routes (TASK-105a · `FLAG-1`). `class-validator`
 * shapes each request for the global pipe and OpenAPI; the rules that need
 * the catalogue (a surface's variants and goals, shares summing to 100%, a
 * winner only on conclude) are the contracts schemas', applied by the
 * controllers so the console and the API cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateNested,
} from 'class-validator';
import {
  EXPERIMENT_ACTIONS,
  EXPERIMENT_EXCLUSIONS,
  EXPERIMENT_GOALS,
  EXPERIMENT_STATES,
  EXPERIMENT_SURFACES,
  FLAG_PLATFORMS,
  type ExperimentAction,
  type ExperimentAudience,
  type ExperimentGoal,
  type ExperimentSurface,
  type FlagPlatform,
} from '@jeiger/contracts';

import { IsFlagTargetingConstraint } from './flags.dto.js';

const SURFACE_KEYS = EXPERIMENT_SURFACES.map((surface) => surface.key);
const EXPERIMENT_KEY = /^[a-z][a-z0-9_]{1,62}$/u;
const AUDIENCE_DESCRIPTION =
  'Who, inside the surface flag’s audience, may be included — the flags’ targeting vocabulary ' +
  '(AND across dimensions, OR within one; a dimension the request cannot answer does not match). ' +
  '`cohort` lists the only people who may be included.';

export class ExperimentKeyParamDto {
  @ApiProperty({ example: 'liked_you_layout_2026_10' })
  @Matches(EXPERIMENT_KEY)
  key!: string;
}

export class ExperimentSurfaceParamDto {
  @ApiProperty({ enum: SURFACE_KEYS })
  @IsIn(SURFACE_KEYS)
  surface!: ExperimentSurface;
}

export class ExperimentVariantDto {
  @ApiProperty({ example: 'grid', description: 'A variant the surface’s code knows.' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  key!: string;

  @ApiProperty({ minimum: 0, maximum: 10_000, description: 'Share in basis points.' })
  @IsInt()
  @Min(0)
  @Max(10_000)
  weightBps!: number;
}

class ExperimentFieldsDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty({ type: [ExperimentVariantDto], minItems: 2, maxItems: 5 })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => ExperimentVariantDto)
  variants!: ExperimentVariantDto[];

  @ApiProperty({ minimum: 0, maximum: 100, description: 'Share of the audience let in.' })
  @IsInt()
  @Min(0)
  @Max(100)
  trafficPct!: number;

  @ApiProperty({
    enum: EXPERIMENT_GOALS,
    nullable: true,
    description: 'The domain event counted as a conversion; null counts exposures only.',
  })
  @IsOptional()
  @IsIn(EXPERIMENT_GOALS)
  goal!: ExperimentGoal | null;
}

export class CreateExperimentDto extends ExperimentFieldsDto {
  @ApiProperty({ example: 'liked_you_layout_2026_10', description: 'This run’s own key.' })
  @Matches(EXPERIMENT_KEY)
  key!: string;

  @ApiProperty({ enum: SURFACE_KEYS })
  @IsIn(SURFACE_KEYS)
  surface!: ExperimentSurface;

  @ApiPropertyOptional({ nullable: true, maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  description?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: AUDIENCE_DESCRIPTION,
    example: { countries: ['US'] },
  })
  @IsOptional()
  @Validate(IsFlagTargetingConstraint)
  audience?: ExperimentAudience;
}

export class UpdateExperimentDto extends ExperimentFieldsDto {
  @ApiProperty({ nullable: true, maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  description!: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true, description: AUDIENCE_DESCRIPTION })
  @Validate(IsFlagTargetingConstraint)
  audience!: ExperimentAudience;
}

export class ExperimentTransitionDto {
  @ApiProperty({ enum: EXPERIMENT_ACTIONS })
  @IsIn(EXPERIMENT_ACTIONS)
  action!: ExperimentAction;

  @ApiPropertyOptional({ description: 'With `conclude` only: the arm judged best.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  winner?: string;
}

export class ExperimentAssignmentQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;

  @ApiPropertyOptional({ description: 'ISO-3166-1 alpha-2 the request would carry.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  city?: string;

  @ApiPropertyOptional({ enum: FLAG_PLATFORMS })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;
}

/** `platform` and `device` — the only things a client may say about itself (ADR-015 §7). */
export class ExperimentHintsDto {
  @ApiPropertyOptional({ enum: FLAG_PLATFORMS })
  @IsOptional()
  @IsIn(FLAG_PLATFORMS)
  platform?: FlagPlatform;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  device?: string;
}

/* ------------------------------------------------------------- responses */

export class ExperimentResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: SURFACE_KEYS }) surface!: string;
  @ApiProperty({ description: 'The flag whose audience the experiment runs inside.' })
  flag!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ enum: EXPERIMENT_STATES }) state!: string;
  @ApiProperty({ type: [ExperimentVariantDto] }) variants!: ExperimentVariantDto[];
  @ApiProperty({ description: 'The status quo: the surface’s first variant.' }) control!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) audience!: ExperimentAudience;
  @ApiProperty({ minimum: 0, maximum: 100 }) trafficPct!: number;
  @ApiProperty({ enum: EXPERIMENT_GOALS, nullable: true }) goal!: string | null;
  @ApiProperty({ nullable: true }) winner!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) startedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) endedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ExperimentListResponse {
  @ApiProperty({ type: [ExperimentResponse] }) items!: ExperimentResponse[];
}

export class ExperimentVariantResult {
  @ApiProperty() variant!: string;
  @ApiProperty() weightBps!: number;
  @ApiProperty({ description: 'People shown this arm.' }) exposed!: number;
  @ApiProperty({ description: 'Of them, people who converted after their first exposure.' })
  converted!: number;
  @ApiProperty({
    nullable: true,
    description: 'converted ÷ exposed; null before anybody is shown it.',
  })
  conversionRate!: number | null;
}

export class ExperimentResultsResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ enum: SURFACE_KEYS }) surface!: string;
  @ApiProperty({ enum: EXPERIMENT_STATES }) state!: string;
  @ApiProperty({ enum: EXPERIMENT_GOALS, nullable: true }) goal!: string | null;
  @ApiProperty() control!: string;
  @ApiProperty({ format: 'date-time', nullable: true }) startedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) endedAt!: string | null;
  @ApiProperty({ type: [ExperimentVariantResult] }) variants!: ExperimentVariantResult[];
}

export class ExperimentExposureRecord {
  @ApiProperty() variant!: string;
  @ApiProperty({ format: 'date-time' }) firstExposedAt!: string;
  @ApiProperty({ format: 'date-time' }) lastExposedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true }) convertedAt!: string | null;
}

export class ExperimentAssignmentExplanationResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true }) variant!: string | null;
  @ApiProperty({
    enum: EXPERIMENT_EXCLUSIONS,
    nullable: true,
    description: 'The first gate that kept them out.',
  })
  excludedBy!: string | null;
  @ApiProperty({ type: ExperimentExposureRecord, nullable: true })
  exposure!: ExperimentExposureRecord | null;
}

export class ExperimentAssignmentsResponse {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string', nullable: true },
    description: 'Every surface: your arm, or null for the status quo.',
    example: { bee_pilot: null, suggest_a_date: 'shown', liked_you_layout: null },
  })
  assignments!: Record<string, string | null>;
}

export class ExperimentExposureResponse {
  @ApiProperty({ enum: SURFACE_KEYS }) surface!: string;
  @ApiProperty({ nullable: true, description: 'The arm recorded; null — show the status quo.' })
  variant!: string | null;
}
