/**
 * The Super Admin finance and coupon consoles' shapes (feature map §28 last
 * row, §29; `MON-5`).
 */

import {
  AD_PLACEMENTS,
  FORECAST_HISTORY_MONTHS,
  FORECAST_HORIZON_MONTHS,
  COUPON_DURATIONS,
  COUPON_KINDS,
  REVENUE_DIMENSIONS,
  TRANSACTION_TYPES,
  WEBHOOK_STATUSES,
  type CouponDuration,
  type CouponKind,
  type RevenueDimension,
  type WebhookStatus,
} from '@jeiger/contracts';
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
} from 'class-validator';

/**
 * The window every finance query takes.
 *
 * Both bounds are required rather than defaulted to "the last 30 days": a
 * revenue figure whose window the caller did not state is a figure somebody
 * will quote without the window, and the first question anybody asks about a
 * revenue number is "over what period".
 */
export class FinanceWindowQueryDto {
  @ApiProperty({ description: 'Inclusive lower bound, ISO-8601.' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ description: 'Exclusive upper bound, ISO-8601.' })
  @IsISO8601({ strict: true })
  to!: string;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/u;

/** TASK-092h · `GET /admin/finance/cohorts`. */
export class CohortQueryDto {
  @ApiProperty({ example: '2026-01', description: 'First cohort month, `YYYY-MM` (UTC).' })
  @Matches(MONTH)
  from!: string;

  @ApiProperty({
    example: '2026-06',
    description: 'Last cohort month, `YYYY-MM`; at most 24 cohorts.',
  })
  @Matches(MONTH)
  to!: string;

  @ApiPropertyOptional({
    example: '2026-09',
    description: 'The month LTV is accumulated up to; omitted, the current UTC month.',
  })
  @IsOptional()
  @Matches(MONTH)
  asOf?: string;
}

/** TASK-092h · `GET /admin/finance/forecast`. */
export class ForecastQueryDto {
  @ApiPropertyOptional({
    minimum: FORECAST_HISTORY_MONTHS.min,
    maximum: FORECAST_HISTORY_MONTHS.max,
    default: FORECAST_HISTORY_MONTHS.default,
    description: 'Complete months of history the trend is drawn through.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(FORECAST_HISTORY_MONTHS.min)
  @Max(FORECAST_HISTORY_MONTHS.max)
  months?: number;

  @ApiPropertyOptional({
    minimum: FORECAST_HORIZON_MONTHS.min,
    maximum: FORECAST_HORIZON_MONTHS.max,
    default: FORECAST_HORIZON_MONTHS.default,
    description: 'Months projected, the current one first.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(FORECAST_HORIZON_MONTHS.min)
  @Max(FORECAST_HORIZON_MONTHS.max)
  horizon?: number;
}

export class RevenueQueryDto extends FinanceWindowQueryDto {
  @ApiProperty({
    enum: REVENUE_DIMENSIONS,
    description:
      '`MON-5`: revenue by stream, region, plan, surface, transaction type or partner (P92a; `none` = no partner).',
  })
  @IsIn(REVENUE_DIMENSIONS)
  dimension!: RevenueDimension;
}

export class WebhookLogQueryDto {
  @ApiPropertyOptional({ enum: WEBHOOK_STATUSES })
  @IsOptional()
  @IsIn(WEBHOOK_STATUSES)
  status?: WebhookStatus;

  @ApiPropertyOptional({ default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class RevenueBucketResponse {
  @ApiProperty({ description: 'The dimension value; `unattributed` where the column was null.' })
  key!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'GMV — everything that moved through JEIGER, in minor units.' })
  gross!: number;
  @ApiProperty({ description: 'Net — what JEIGER retained (the sum of `fee_amount`).' })
  net!: number;
  @ApiProperty({
    description: 'Returned in the window, as a positive number. Not netted off `gross`.',
  })
  refunded!: number;
  @ApiProperty({ description: 'Lost to chargebacks in the window, as a positive number.' })
  chargedBack!: number;
  @ApiProperty() tax!: number;
  @ApiProperty() count!: number;
}

export class RevenueResponse {
  @ApiProperty({ type: [RevenueBucketResponse] }) items!: RevenueBucketResponse[];
}

/** P92a · rows missing each required dimension. `partner` is never required, so it is absent. */
export class AttributionGapCountsResponse {
  @ApiProperty() stream!: number;
  @ApiProperty() region!: number;
  @ApiProperty() plan!: number;
  @ApiProperty() surface!: number;
}

export class AttributionTypeCoverageResponse {
  @ApiProperty({ enum: TRANSACTION_TYPES }) type!: string;
  @ApiProperty() rows!: number;
  @ApiProperty({ description: 'Rows carrying every dimension their type requires.' })
  attributed!: number;
  @ApiProperty({ type: AttributionGapCountsResponse }) gaps!: AttributionGapCountsResponse;
}

/** P92a · `GET /admin/finance/attribution` (`AttributionCoverageSchema`). */
export class AttributionCoverageResponse {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty() rows!: number;
  @ApiProperty() attributed!: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'attributed / rows, 0…1; `null` when the window holds no rows.',
  })
  coverage!: number | null;
  @ApiProperty({ type: [AttributionTypeCoverageResponse] })
  byType!: AttributionTypeCoverageResponse[];
}

export class AdFreeRevenueResponse {
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Minor units.' }) amount!: number;
}

export class AdFreeConversionRowResponse {
  @ApiProperty({ enum: [...AD_PLACEMENTS, 'unknown'] }) placement!: string;
  @ApiProperty() impressions!: number;
  @ApiProperty() conversions!: number;
  @ApiProperty({ type: Number, nullable: true, description: '`null` where nothing was served.' })
  rate!: number | null;
  @ApiProperty({ type: [AdFreeRevenueResponse] }) revenue!: AdFreeRevenueResponse[];
}

export class AdFreeConversionTotalsResponse {
  @ApiProperty() impressions!: number;
  @ApiProperty() conversions!: number;
  @ApiProperty({ type: Number, nullable: true }) rate!: number | null;
}

/** TASK-092g · `GET /admin/finance/ad-free-conversions` (`AdFreeConversionReportSchema`). */
export class AdFreeConversionReportResponse {
  @ApiProperty() from!: string;
  @ApiProperty() to!: string;
  @ApiProperty({ type: [AdFreeConversionRowResponse] }) placements!: AdFreeConversionRowResponse[];
  @ApiProperty({ type: AdFreeConversionTotalsResponse }) totals!: AdFreeConversionTotalsResponse;
}

export class RecurringRevenueResponse {
  @ApiProperty() currency!: string;
  @ApiProperty({
    description: 'Monthly recurring revenue, minor units. Lifetime plans count zero.',
  })
  mrr!: number;
  @ApiProperty({ description: '`mrr × 12`, stated so nobody annualises twice.' }) arr!: number;
  @ApiProperty() subscriptions!: number;
}

export class RecurringRevenueListResponse {
  @ApiProperty({ type: [RecurringRevenueResponse] }) items!: RecurringRevenueResponse[];
}

export class ReconciliationResponse {
  @ApiProperty() windowStart!: string;
  @ApiProperty() windowEnd!: string;
  @ApiProperty({ description: 'Rows failing the ledger invariants.' }) violations!: number;
  @ApiProperty({ description: '`pending` for longer than the threshold.' }) stuckPending!: number;
  @ApiProperty({ description: 'Succeeded with no provider reference.' })
  missingProviderRef!: number;
  @ApiProperty({ description: 'Disputes pointing at no ledger row.' }) orphanDisputes!: number;
  @ApiProperty({ description: 'Webhook deliveries a handler could not process.' })
  failedWebhooks!: number;
}

export class FailureSummaryResponse {
  @ApiProperty({ description: 'Failed charge attempts in the window — one row per attempt.' })
  failed!: number;
  @ApiProperty() failedAmount!: number;
  @ApiProperty({ description: 'Dunning retries currently outstanding.' }) retriesScheduled!: number;
}

export class TaxCreditResponse {
  @ApiProperty({ description: 'Tax charged on paid invoices in the window, minor units.' })
  tax!: number;
  @ApiProperty({ description: 'Customer balance applied to paid invoices in the window.' })
  credit!: number;
  @ApiProperty() count!: number;
}

export class WebhookEventResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() provider!: string;
  @ApiProperty({ description: 'The provider’s own event id — what a replay repeats.' })
  eventId!: string;
  @ApiProperty() type!: string;
  @ApiProperty({ enum: WEBHOOK_STATUSES }) status!: WebhookStatus;
  @ApiProperty() attempts!: number;
  @ApiProperty({ nullable: true }) error!: string | null;
  @ApiProperty() receivedAt!: string;
  @ApiProperty({ nullable: true }) processedAt!: string | null;
}

export class WebhookEventListResponse {
  @ApiProperty({ type: [WebhookEventResponse] }) items!: WebhookEventResponse[];
}

export class PayoutResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) payoutAccountId!: string;
  @ApiProperty() amount!: number;
  @ApiProperty() currency!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) arrivalDate!: string | null;
  @ApiProperty({ nullable: true }) failureCode!: string | null;
  @ApiProperty() createdAt!: string;
}

export class PayoutListResponse {
  @ApiProperty({ type: [PayoutResponse] }) items!: PayoutResponse[];
}

/* -------------------------------------------------------------- coupons */

export class CreateCouponDto {
  @ApiProperty({ description: 'Letters, digits, `-` and `_`. Stored upper-cased.' })
  @IsString()
  @MaxLength(64)
  code!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(200)
  name!: string;

  @ApiProperty({ enum: COUPON_KINDS })
  @IsIn(COUPON_KINDS)
  kind!: CouponKind;

  @ApiProperty({ description: 'Basis points for `pct`, minor units for `fixed`. Never a decimal.' })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  value!: number;

  @ApiPropertyOptional({ nullable: true, description: 'Required for `fixed`, refused for `pct`.' })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/u)
  currency?: string | null;

  @ApiProperty({ enum: COUPON_DURATIONS })
  @IsIn(COUPON_DURATIONS)
  duration!: CouponDuration;

  @ApiPropertyOptional({ nullable: true, description: 'Belongs to `repeating` and nothing else.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  durationInPeriods?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Null is unlimited.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxRedemptions?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;

  @ApiPropertyOptional({ type: [String], description: 'Empty means every plan.' })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  planIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Empty means every country.' })
  @IsOptional()
  @IsArray()
  @Matches(/^[A-Z]{2}$/u, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class SetCouponActiveDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

export class CouponResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: COUPON_KINDS }) kind!: CouponKind;
  @ApiProperty() value!: number;
  @ApiProperty({ nullable: true }) currency!: string | null;
  @ApiProperty({ enum: COUPON_DURATIONS }) duration!: CouponDuration;
  @ApiProperty({ nullable: true }) durationInPeriods!: number | null;
  @ApiProperty({ nullable: true }) maxRedemptions!: number | null;
  @ApiProperty() redeemedCount!: number;
  @ApiProperty({ nullable: true }) expiresAt!: string | null;
  @ApiProperty({ type: [String] }) planIds!: string[];
  @ApiProperty({ type: [String] }) countries!: string[];
  @ApiProperty() active!: boolean;
  @ApiProperty() createdAt!: string;
}

export class CouponListResponse {
  @ApiProperty({ type: [CouponResponse] }) items!: CouponResponse[];
}

export class CouponIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class TransactionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class AdminRefundDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Minor units. Omitted refunds the remainder.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number | null;

  @ApiPropertyOptional({ enum: ['duplicate', 'fraudulent', 'requested_by_customer'] })
  @IsOptional()
  @IsIn(['duplicate', 'fraudulent', 'requested_by_customer'])
  reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
}
