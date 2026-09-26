/**
 * DTOs for the price book's admin routes (TASK-092c). `class-validator` shapes
 * the request for the global pipe and OpenAPI; the cross-field rules (a test
 * price names both test and variant, an intro below its price, an end after the
 * start, variant shares summing to 100%) are the contracts schemas', applied by
 * the controller so the console and the API cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
import { PRICE_PLATFORMS, PRICE_TEST_STATUSES, type PricePlatform } from '@jeiger/contracts';

export class PlanPriceParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  priceId!: string;
}

export class PriceTestIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  testId!: string;
}

export class PriceRowIntroDto {
  @ApiProperty({ description: 'The intro price per period, minor units.' })
  @IsInt()
  @Min(0)
  amount!: number;

  @ApiProperty({ minimum: 1, maximum: 24 })
  @IsInt()
  @Min(1)
  @Max(24)
  periods!: number;
}

export class SchedulePriceDto {
  @ApiPropertyOptional({ nullable: true, description: 'ISO-3166-1 alpha-2; omitted is anywhere.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string | null;

  @ApiPropertyOptional({ enum: PRICE_PLATFORMS, nullable: true })
  @IsOptional()
  @IsIn(PRICE_PLATFORMS)
  platform?: PricePlatform | null;

  @ApiProperty({ example: 'GBP' })
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ description: 'Minor units per billing period.' })
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  amount!: number;

  @ApiPropertyOptional({ type: PriceRowIntroDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => PriceRowIntroDto)
  intro?: PriceRowIntroDto | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  priceTestId?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'A variant key of `priceTestId`.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  variant?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Omitted means now; never in the past.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  effectiveFrom?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  effectiveUntil?: string | null;
}

export class EndPriceDto {
  @ApiProperty({ description: 'When the price stops applying; not in the past.' })
  @IsISO8601({ strict: true })
  effectiveUntil!: string;
}

export class QuoteQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string;

  @ApiPropertyOptional({ enum: PRICE_PLATFORMS, default: 'web' })
  @IsOptional()
  @IsIn(PRICE_PLATFORMS)
  platform?: PricePlatform;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Quote as this account (their price-test variant); omitted is a visitor.',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({
    description: 'Quote at this instant (a scheduled price); omitted is now.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  at?: string;
}

export class PlanFilterQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  planId?: string;
}

export class ParityQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;
}

export class PriceTestVariantDto {
  @ApiProperty({ example: 'control' })
  @Matches(/^[a-z][a-z0-9_]{0,39}$/u)
  key!: string;

  @ApiProperty({ description: 'Share of buyers in basis points; a test’s shares sum to 10 000.' })
  @IsInt()
  @Min(0)
  @Max(10_000)
  weightBps!: number;
}

export class CreatePriceTestDto {
  @ApiProperty({ example: 'premium_gb_q4' })
  @Matches(/^[a-z][a-z0-9_]{0,39}$/u)
  key!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(200)
  name!: string;

  @ApiProperty({ type: [PriceTestVariantDto] })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => PriceTestVariantDto)
  variants!: PriceTestVariantDto[];
}

export class PriceTestStatusDto {
  @ApiProperty({ enum: PRICE_TEST_STATUSES.filter((status) => status !== 'draft') })
  @IsIn(['running', 'ended'])
  status!: 'running' | 'ended';
}

/* ---------------------------------------------------------------- responses */

class MoneyResponse {
  @ApiProperty() amount!: number;
  @ApiProperty() currency!: string;
}

export class PriceRowResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ enum: PRICE_PLATFORMS, nullable: true }) platform!: PricePlatform | null;
  @ApiProperty() currency!: string;
  @ApiProperty() amount!: number;
  @ApiProperty({ type: PriceRowIntroDto, nullable: true }) intro!: PriceRowIntroDto | null;
  @ApiProperty({ format: 'uuid', nullable: true }) priceTestId!: string | null;
  @ApiProperty({ nullable: true }) variant!: string | null;
  @ApiProperty() effectiveFrom!: string;
  @ApiProperty({ nullable: true }) effectiveUntil!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) createdBy!: string | null;
  @ApiProperty() createdAt!: string;
}

export class PriceRowListResponse {
  @ApiProperty({ type: [PriceRowResponse] }) items!: PriceRowResponse[];
}

class PriceTestAssignmentResponse {
  @ApiProperty({ format: 'uuid' }) testId!: string;
  @ApiProperty() variant!: string;
}

export class PriceQuoteResponse {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ enum: PRICE_PLATFORMS }) platform!: PricePlatform;
  @ApiProperty() at!: string;
  @ApiProperty({ description: 'The first period’s charge (the intro price while one applies).' })
  amount!: number;
  @ApiProperty() listAmount!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) introAmount!: number | null;
  @ApiProperty() introPeriods!: number;
  @ApiProperty({ format: 'uuid', nullable: true }) priceRowId!: string | null;
  @ApiProperty({ type: PriceTestAssignmentResponse, nullable: true })
  priceTest!: PriceTestAssignmentResponse | null;
}

export class PriceTestResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: PRICE_TEST_STATUSES }) status!: string;
  @ApiProperty({ type: [PriceTestVariantDto] }) variants!: PriceTestVariantDto[];
  @ApiProperty({ nullable: true }) startedAt!: string | null;
  @ApiProperty({ nullable: true }) endedAt!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class PriceTestListResponse {
  @ApiProperty({ type: [PriceTestResponse] }) items!: PriceTestResponse[];
}

export class PriceParityRowResponse {
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ type: MoneyResponse, nullable: true }) web!: MoneyResponse | null;
  @ApiProperty({ type: MoneyResponse, nullable: true }) apple!: MoneyResponse | null;
  @ApiProperty({ type: MoneyResponse, nullable: true }) google!: MoneyResponse | null;
  @ApiProperty({ nullable: true }) appleWithinTolerance!: boolean | null;
  @ApiProperty({ nullable: true }) googleWithinTolerance!: boolean | null;
}

export class PriceParityReportResponse {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() toleranceBps!: number;
  @ApiProperty({ type: [PriceParityRowResponse] }) rows!: PriceParityRowResponse[];
}
