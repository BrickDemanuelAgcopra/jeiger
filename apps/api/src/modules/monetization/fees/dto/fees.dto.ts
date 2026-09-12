/**
 * The fee-schedule console's request and response shapes (`MON-1`, feature map
 * §39).
 *
 * **`FeeScheduleInputSchema` in `@jeiger/contracts` is the authority.** These
 * classes exist because `apps/api`'s global `ValidationPipe` is
 * `class-validator` (CLAUDE.md, Validation) and because Swagger builds its
 * document from decorated classes — but the four cross-field rules a fee has
 * (`tiered` pairs with `tiers`, everything else with `value`, `min <= max`, a
 * percentage's range) are *not* restated here. The controller parses the
 * validated DTO through the zod schema, so there is exactly one statement of
 * what a fee is and the web and mobile clients validate against the same one.
 */

import { FEE_STREAMS, FEE_TYPES, type FeeStream, type FeeType } from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class FeeTierDto {
  @ApiProperty({
    nullable: true,
    description: 'Inclusive ceiling of the band in minor units; null on the final rung.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  upTo?: number | null;

  @ApiProperty({ description: 'Basis points charged on the part of the amount inside this band.' })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  bps!: number;

  @ApiPropertyOptional({ description: 'A flat addition for this band, in minor units.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  fixed?: number;
}

export class CreateFeeScheduleDto {
  @ApiProperty({ enum: FEE_STREAMS })
  @IsIn(FEE_STREAMS)
  stream!: FeeStream;

  @ApiPropertyOptional({ nullable: true, description: 'ISO-3166-1 alpha-2.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  region?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  planId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'An integration partner or certified member. No `partners` table until P106.',
  })
  @IsOptional()
  @IsUUID()
  partnerId?: string | null;

  @ApiProperty({
    description: 'The row applies from this instant. Rows are never edited in place.',
  })
  @IsISO8601({ strict: true })
  effectiveDate!: string;

  @ApiProperty({ enum: FEE_TYPES })
  @IsIn(FEE_TYPES)
  feeType!: FeeType;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Basis points for `pct`, minor units for `fixed`. Never a decimal.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  value?: number | null;

  @ApiPropertyOptional({ type: [FeeTierDto], nullable: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeTierDto)
  tiers?: FeeTierDto[] | null;

  @ApiProperty({
    description: 'ISO-4217. A charge in another currency is refused, never converted.',
  })
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiPropertyOptional({ nullable: true, description: 'Floor in minor units, applied last.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  min?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Ceiling in minor units.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  max?: number | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Operator note. Never rendered as a link.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class FeeScheduleQueryDto {
  @ApiPropertyOptional({ enum: FEE_STREAMS })
  @IsOptional()
  @IsIn(FEE_STREAMS)
  stream?: FeeStream;
}

/** `GET /admin/fee-schedule/preview` — what would this charge, and why. */
export class FeePreviewQueryDto {
  @ApiProperty({ enum: FEE_STREAMS })
  @IsIn(FEE_STREAMS)
  stream!: FeeStream;

  @ApiProperty({ description: 'The amount the fee would be taken from, in minor units.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  amount!: number;

  @ApiProperty()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  region?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ description: 'Resolve as of this instant rather than now.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  at?: string;
}

export class FeeScheduleIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class FeeScheduleResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: FEE_STREAMS }) stream!: FeeStream;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ nullable: true }) planId!: string | null;
  @ApiProperty({ nullable: true }) partnerId!: string | null;
  @ApiProperty() effectiveDate!: string;
  @ApiProperty({ enum: FEE_TYPES }) feeType!: FeeType;
  @ApiProperty({ nullable: true }) value!: number | null;
  @ApiProperty({ type: [FeeTierDto], nullable: true }) tiers!: FeeTierDto[] | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) min!: number | null;
  @ApiProperty({ nullable: true }) max!: number | null;
  @ApiProperty() active!: boolean;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ nullable: true }) updatedBy!: string | null;
  @ApiProperty() updatedAt!: string;
}

export class FeeScheduleListResponse {
  @ApiProperty({ type: [FeeScheduleResponse] }) items!: FeeScheduleResponse[];
}

/**
 * The preview, which is deliberately the *whole* ladder rather than only the
 * winner.
 *
 * An operator debugging a commission needs to see the row that won and the
 * rows it beat — "the global row is 5% but this partner has a 3% row from
 * March" is the answer, and showing only `3%` leaves them to reconstruct it.
 */
export class FeePreviewResponse {
  @ApiProperty({ description: 'The fee, in minor units of `currency`.' }) feeAmount!: number;
  @ApiProperty({ description: 'Before `min`/`max` were applied.' }) rawAmount!: number;
  @ApiProperty({ nullable: true, enum: ['min', 'max'] }) clampedBy!: 'min' | 'max' | null;
  @ApiProperty() currency!: string;
  @ApiProperty({
    type: [FeeScheduleResponse],
    description: 'Every applicable row, most specific first. The first is the one that applied.',
  })
  candidates!: FeeScheduleResponse[];
}
