/**
 * The subscriber-facing request and response shapes (`PAY-1`, `PLAN-3`).
 *
 * **The zod schemas in `@jeiger/contracts` are the authority.** These classes
 * exist because the global `ValidationPipe` is `class-validator` and because
 * Swagger builds its document from decorated classes; the cross-field rules —
 * "reason `other` needs a comment", "a `fixed` coupon needs a currency" — are
 * stated once, in the contracts package, and applied by the service. A web
 * client validating before it sends and the API validating on receipt therefore
 * agree by construction.
 *
 * **No response here carries a Stripe identifier a client does not need.** The
 * SetupIntent client secret is the exception and it is the point: it is scoped
 * to one intent, and it is what lets Elements talk to Stripe directly so a card
 * never transits JEIGER.
 */

import {
  COMMERCE_SURFACES,
  SUBSCRIPTION_CANCEL_REASONS,
  SUBSCRIPTION_STATUSES,
  type CommerceSurface,
  type SubscriptionCancelReason,
  type SubscriptionStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/* --------------------------------------------------------------- billing */

export class BillingProfileResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ nullable: true }) currency!: string | null;
  @ApiProperty({ nullable: true }) taxId!: string | null;
  @ApiProperty({
    nullable: true,
    description: 'The saved method charged by default, if one is set.',
  })
  defaultPaymentMethodId!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class UpdateBillingProfileDto {
  @ApiPropertyOptional({ nullable: true, description: 'ISO-3166-1 alpha-2.' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/u)
  country?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'ISO-4217.' })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/u)
  currency?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'A VAT/GST registration number. Goes on the invoice and nowhere else.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taxId?: string | null;
}

export class PaymentMethodResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: '`card`, `sepa_debit`, `link`… Stripe’s own word.' }) kind!: string;
  @ApiProperty({ nullable: true }) brand!: string | null;
  @ApiProperty({
    nullable: true,
    description: 'The last four digits. No other card data exists here.',
  })
  last4!: string | null;
  @ApiProperty({ nullable: true }) expMonth!: number | null;
  @ApiProperty({ nullable: true }) expYear!: number | null;
  @ApiProperty() isDefault!: boolean;
  @ApiProperty() createdAt!: string;
}

export class PaymentMethodListResponse {
  @ApiProperty({ type: [PaymentMethodResponse] }) items!: PaymentMethodResponse[];
}

export class SetupIntentResponse {
  @ApiProperty({
    description:
      'Hand this to Stripe Elements. It is scoped to one SetupIntent; the card is exchanged with Stripe directly and never transits JEIGER.',
  })
  clientSecret!: string;

  @ApiProperty({ description: 'The Stripe customer the method will be attached to.' })
  customerId!: string;
}

/* --------------------------------------------------------- subscriptions */

export class CreateSubscriptionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'A saved method. Omitted uses the billing profile’s default.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string | null;

  @ApiPropertyOptional({
    enum: COMMERCE_SURFACES,
    description: 'Where the purchase started, for MON-5’s revenue-by-surface split.',
  })
  @IsOptional()
  @IsIn(COMMERCE_SURFACES)
  surface?: CommerceSurface;

  @ApiPropertyOptional({
    nullable: true,
    pattern: '^[A-Za-z0-9_-]{22}$',
    description:
      'TASK-092g · the `upgradePrompt.promptId` of the "remove ads" prompt that brought the buyer here. Attributed when it is theirs, unexpired and the plan grants `ads.free`; ignored otherwise, never refused.',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{22}$/u)
  adPromptId?: string | null;
}

export class ChangeSubscriptionDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The plan to move to. Upgrade and downgrade are one verb.',
  })
  @IsUUID()
  planId!: string;
}

/** TASK-324 · `POST /businesses/:id/plan-subscriptions`. */
export class ListingSubscribeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'A saved method of the caller’s. Omitted uses their default.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string | null;
}

export class CancelSubscriptionDto {
  @ApiProperty({ enum: SUBSCRIPTION_CANCEL_REASONS })
  @IsIn(SUBSCRIPTION_CANCEL_REASONS)
  reason!: SubscriptionCancelReason;

  @ApiPropertyOptional({ nullable: true, description: 'Required when the reason is `other`.' })
  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  comment?: string | null;

  @ApiPropertyOptional({
    default: false,
    description:
      'End it now rather than at the end of the period already paid for. Off by default so nobody accidentally throws away time they bought.',
  })
  @IsOptional()
  @IsBoolean()
  immediate?: boolean;
}

export class SnoozeSubscriptionDto {
  @ApiProperty({ description: 'Bounded by `billing.snooze_max_days`.' })
  @IsInt()
  @Min(1)
  @Max(365)
  days!: number;
}

export class SubscriptionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class SubscriptionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ enum: SUBSCRIPTION_STATUSES }) status!: SubscriptionStatus;
  @ApiProperty({ nullable: true }) currentPeriodStart!: string | null;
  @ApiProperty({ nullable: true }) currentPeriodEnd!: string | null;
  @ApiProperty({ nullable: true }) trialEndsAt!: string | null;
  @ApiProperty({ nullable: true, description: 'When a failed renewal stops entitling.' })
  graceEndsAt!: string | null;
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty({ enum: SUBSCRIPTION_CANCEL_REASONS, nullable: true })
  cancelReason!: SubscriptionCancelReason | null;
  @ApiProperty({ nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true }) snoozedUntil!: string | null;
  @ApiProperty({ description: 'Recovery attempts made on the current failure.' })
  dunningAttempt!: number;
  @ApiProperty({ nullable: true }) nextRetryAt!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({
    enum: ['web', 'apple', 'google'],
    description:
      'Who bills it (P78). A store subscription is managed at the store: cancel, snooze and plan changes answer 409 `managed_by_store`.',
  })
  store!: 'web' | 'apple' | 'google';
  @ApiProperty({ nullable: true }) storeProductId!: string | null;
  @ApiProperty() autoRenew!: boolean;
  @ApiProperty({
    description:
      'TASK-092b · a lifetime purchase: never renews, so cancel, snooze and plan changes answer 409 `not_renewing`; its one verb is `POST /me/subscriptions/:id/refund`.',
  })
  perpetual!: boolean;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'The charge a lifetime purchase was bought with.',
  })
  purchaseTransactionId!: string | null;
  @ApiProperty() createdAt!: string;
}

export class SubscriptionListResponse {
  @ApiProperty({ type: [SubscriptionResponse] }) items!: SubscriptionResponse[];
}

/* --------------------------------------------------------- lifetime plans */

/** `POST /me/lifetime-purchases` (TASK-092b). No coupon: see `LifetimePurchaseRequestSchema`. */
export class LifetimePurchaseDto {
  @ApiProperty({ format: 'uuid', description: 'A plan whose interval is `lifetime`.' })
  @IsUUID()
  planId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'A saved method: the charge is confirmed at once. Omitted, Elements confirms it.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;

  @ApiPropertyOptional({
    enum: COMMERCE_SURFACES,
    description: 'Where the purchase started, for MON-5’s revenue-by-surface split.',
  })
  @IsOptional()
  @IsIn(COMMERCE_SURFACES)
  surface?: CommerceSurface;

  @ApiPropertyOptional({
    nullable: true,
    pattern: '^[A-Za-z0-9_-]{22}$',
    description:
      'TASK-092g · the `upgradePrompt.promptId` of the "remove ads" prompt that brought the buyer here. Attributed when it is theirs, unexpired and the plan grants `ads.free`; ignored otherwise, never refused.',
  })
  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{22}$/u)
  adPromptId?: string | null;
}

export class LifetimePurchasePlanResponse {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Minor units, resolved for the buyer’s country.' }) amount!: number;
  @ApiProperty() currency!: string;
}

export class LifetimePurchaseResponse {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: ['pending', 'requires_action', 'succeeded', 'failed', 'cancelled'] })
  status!: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'cancelled';
  @ApiProperty({ nullable: true, description: 'For Stripe Elements; never logged.' })
  clientSecret!: string | null;
  @ApiProperty({ type: LifetimePurchasePlanResponse }) plan!: LifetimePurchasePlanResponse;
  @ApiProperty({
    type: SubscriptionResponse,
    nullable: true,
    description: 'The perpetual row once the money has arrived; `null` until then.',
  })
  subscription!: SubscriptionResponse | null;
}

/* ---------------------------------------------------------------- money */

export class TransactionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() type!: string;
  @ApiProperty({ description: 'Gross, in minor units.' }) amount!: number;
  @ApiProperty({ description: 'What JEIGER retained, in minor units.' }) feeAmount!: number;
  @ApiProperty() taxAmount!: number;
  @ApiProperty() refundedAmount!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) stream!: string | null;
  @ApiProperty() surface!: string;
  @ApiProperty() status!: string;
  @ApiProperty() createdAt!: string;
}

export class TransactionListResponse {
  @ApiProperty({ type: [TransactionResponse] }) items!: TransactionResponse[];
}

export class InvoiceResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ nullable: true, description: 'The number on the document; Stripe assigns it.' })
  number!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty() amountDue!: number;
  @ApiProperty() amountPaid!: number;
  @ApiProperty() taxAmount!: number;
  @ApiProperty() creditAmount!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) periodStart!: string | null;
  @ApiProperty({ nullable: true }) periodEnd!: string | null;
  @ApiProperty({
    nullable: true,
    description: 'A short-lived signed URL for the archived PDF, when one has been stored.',
  })
  pdfUrl!: string | null;
  @ApiProperty() createdAt!: string;
}

export class InvoiceListResponse {
  @ApiProperty({ type: [InvoiceResponse] }) items!: InvoiceResponse[];
}

export class RefundTransactionDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Minor units. Omitted refunds everything still refundable.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount?: number | null;
}

/* -------------------------------------------------------------- connect */

export class StartConnectOnboardingDto {
  @ApiProperty({ description: 'ISO-3166-1 alpha-2. Fixed for the life of the account.' })
  @Matches(/^[A-Z]{2}$/u)
  country!: string;

  @ApiPropertyOptional({ description: 'ISO-4217.' })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/u)
  currency?: string;
}

export class PayoutAccountResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() ownerType!: string;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty() country!: string;
  @ApiProperty({ nullable: true }) defaultCurrency!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty() chargesEnabled!: boolean;
  @ApiProperty() payoutsEnabled!: boolean;
  @ApiProperty() detailsSubmitted!: boolean;
  @ApiProperty({
    type: [String],
    description:
      'What Stripe is still waiting for, so the dashboard can say more than “restricted”.',
  })
  currentlyDue!: string[];
  @ApiProperty() createdAt!: string;
}

export class ConnectOnboardingResponse {
  @ApiProperty({ type: PayoutAccountResponse }) account!: PayoutAccountResponse;
  @ApiProperty({ description: 'Stripe-hosted, short-lived. Redirect the owner to it.' })
  onboardingUrl!: string;
}

/* -------------------------------------------------------------- coupons */

export class ValidateCouponDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  code!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  planId!: string;
}

export class CouponCheckResponse {
  @ApiProperty() ok!: boolean;
  @ApiProperty({
    nullable: true,
    description: 'A machine-readable refusal code. The copy belongs to the client.',
  })
  reason!: string | null;
  @ApiProperty({ nullable: true, description: 'The price after the discount, in minor units.' })
  discountedAmount!: number | null;
  @ApiProperty({ nullable: true }) name!: string | null;
}
