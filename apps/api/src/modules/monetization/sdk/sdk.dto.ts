/**
 * DTOs for the SDK routes (TASK-107c · `MON-4`). `class-validator` shapes each
 * request for the global pipe and OpenAPI; the rules that need more (a term
 * that ends before it starts, a repeated engine, an engine's input) are the
 * contracts schemas', applied by the controllers, so a console and the API
 * cannot disagree about them. An engine's nested input is `@Allow()`ed here and
 * parsed whole by its contracts schema.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  RPS_DOUBLE_NO_PICK_POLICIES,
  SDK_ENGINES,
  SDK_LICENCE_ACTIONS,
  SDK_LICENCE_STATES,
  type RpsDoubleNoPickPolicy,
  type SdkEngine,
  type SdkLicenceAction,
  type SdkLicenceState,
} from '@jeiger/contracts';

import { SDK_MAX_PAGE } from './sdk.constants.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/u;

/* ------------------------------------------------------------------ params */

export class LicenceIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenceId!: string;
}

export class LicenceKeyParamDto extends LicenceIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  keyId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class BusinessLicenceParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  licenceId!: string;
}

export class BusinessLicenceKeyParamDto extends BusinessLicenceParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  keyId!: string;
}

/* ------------------------------------------------------------------ queries */

export class SdkPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: SDK_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(SDK_MAX_PAGE)
  limit?: number;
}

export class SdkLicenceListQueryDto extends SdkPageQueryDto {
  @ApiPropertyOptional({ enum: SDK_LICENCE_STATES })
  @IsOptional()
  @IsIn(SDK_LICENCE_STATES)
  state?: SdkLicenceState;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only this licensee partner’s licences.' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;
}

export class SdkUsageQueryDto {
  @ApiProperty({ example: '2026-10', description: '`YYYY-MM`, UTC.' })
  @IsString()
  @Matches(MONTH)
  month!: string;
}

/* ------------------------------------------------------------------- bodies */

export class SdkLicenceTermsDto {
  @ApiProperty({ example: 'Arcade Co — RPS engine' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: SDK_ENGINES, isArray: true })
  @IsArray()
  @IsIn(SDK_ENGINES, { each: true })
  engines!: SdkEngine[];

  @ApiProperty({ minimum: 1, example: 600, description: 'Shared by every key of the licence.' })
  @IsInt()
  @Min(1)
  rateLimitPerMinute!: number;

  @ApiProperty({ example: '2026-11-01', description: 'The first UTC day the licence is in force.' })
  @IsString()
  @Matches(DAY)
  startsOn!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-10-31',
    description: 'The last UTC day it is in force; `null` for no end.',
  })
  @IsOptional()
  @IsString()
  @Matches(DAY)
  endsOn!: string | null;
}

export class CreateSdkLicenceDto extends SdkLicenceTermsDto {
  @ApiProperty({ format: 'uuid', description: 'A live `integration` partner that is a business.' })
  @IsUUID()
  partnerId!: string;
}

export class SdkLicenceTransitionDto {
  @ApiProperty({ enum: SDK_LICENCE_ACTIONS })
  @IsIn(SDK_LICENCE_ACTIONS)
  action!: SdkLicenceAction;

  @ApiProperty({ nullable: true, type: String, description: 'Required to suspend or end.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason!: string | null;
}

export class MintSdkKeyDto {
  @ApiProperty({ example: 'production server' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({
    type: [String],
    example: ['203.0.113.0/24'],
    description: 'Address ranges the key may be used from; empty admits every address.',
  })
  @IsArray()
  @IsString({ each: true })
  allowedCidrs!: string[];
}

/* ------------------------------------------------------------------- engines */

export class SdkRpsMatchDto {
  @ApiProperty({ example: 3, description: 'Odd, so a match cannot draw.' })
  @IsInt()
  bestOf!: number;

  @ApiProperty({ enum: RPS_DOUBLE_NO_PICK_POLICIES, example: 'replay' })
  @IsIn(RPS_DOUBLE_NO_PICK_POLICIES)
  doubleNoPick!: RpsDoubleNoPickPolicy;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      'Each cycle as it closed: `{ challenger, challengee }`, each `{ commit, pick, nonce }` or `null` for no reveal. `commit` is `sha256(pick || nonce)` in lower-case hex.',
  })
  @IsArray()
  @Allow()
  cycles!: unknown[];
}

export class SdkMatchingRankDto {
  @ApiProperty({ example: '2026-10-08:viewer-42' })
  @IsString()
  seed!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '`{ interests: string[] }` — the viewer’s own interest keys.',
  })
  @IsObject()
  @Allow()
  viewer!: Record<string, unknown>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Every ranking term’s weight: `priority`, `likedYou`, `proximity`, `recency`, `sharedInterests`, `verified`.',
  })
  @IsObject()
  @Allow()
  weights!: Record<string, unknown>;

  @ApiPropertyOptional({
    minimum: 1,
    description: 'A spotlighted candidate scores `(1 + score) × this`.',
  })
  @IsOptional()
  @Allow()
  spotlightMultiplier?: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      'The pool: `{ id, distanceKm, updatedAt, interests, verified, priority, likedYou, spotlight? }` each, ids your own.',
  })
  @IsArray()
  @Allow()
  candidates!: unknown[];
}

export class SdkReviewAggregateDto {
  @ApiProperty({ example: 5 })
  @IsInt()
  scaleMax!: number;

  @ApiProperty({ example: 3, description: 'Below this many ratings the average is withheld.' })
  @IsInt()
  minReviewsForDisplay!: number;

  @ApiProperty({ type: [Number], example: [5, 4, 4, 3] })
  @IsArray()
  @Allow()
  ratings!: unknown[];
}
