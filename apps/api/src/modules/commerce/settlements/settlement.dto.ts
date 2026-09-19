/**
 * `/me/settlements`, `/events/:eventId/settlement`, `/pay/:chargeId`,
 * `/businesses/:businessId/settlements` and `/admin/settlements` shapes (P77 ·
 * `CS-8`, `PAY-3`). The contracts schemas in `settlements.ts` are the wire
 * truth; these classes are what the global `ValidationPipe` and Swagger read.
 */

import {
  SETTLEMENT_CHARGE_POLICIES,
  SETTLEMENT_CHARGE_STATUSES,
  SETTLEMENT_CLOSE_REASONS,
  SETTLEMENT_HOLD_REASONS,
  SETTLEMENT_PAYOUT_STATUSES,
  SETTLEMENT_STATUSES,
  type SettlementChargePolicy,
  type SettlementChargeStatus,
  type SettlementCloseReason,
  type SettlementHoldReason,
  type SettlementPayoutStatus,
  type SettlementStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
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

/* ------------------------------------------------------------ requests */

export class PayLinkQueryDto {
  @ApiProperty({ description: 'The token from the link — 43 base64url characters.' })
  @IsString()
  @Length(43, 43)
  @Matches(/^[A-Za-z0-9_-]{43}$/u)
  t!: string;
}

export class PayIntentDto {
  @ApiProperty({
    description:
      'The token from the link, in the body: the one request that could spend a payment is not the one a proxy log keeps.',
  })
  @IsString()
  @Length(43, 43)
  @Matches(/^[A-Za-z0-9_-]{43}$/u)
  token!: string;
}

export class SettlementListQueryDto {
  @ApiPropertyOptional({ enum: SETTLEMENT_STATUSES })
  @IsOptional()
  @IsIn(SETTLEMENT_STATUSES)
  status?: SettlementStatus;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminSettlementListQueryDto extends SettlementListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  eventId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The venue.' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

/* ----------------------------------------------------------- responses */

class SettlementCommonResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ nullable: true, type: String }) eventTitle!: string | null;
  @ApiProperty({ example: 'GBP' }) currency!: string;
  @ApiProperty({ description: 'The agreed final cost, minor units.' }) totalAmount!: number;
  @ApiProperty({ enum: SETTLEMENT_STATUSES }) status!: SettlementStatus;
  @ApiProperty({ enum: SETTLEMENT_HOLD_REASONS, nullable: true })
  holdReason!: SettlementHoldReason | null;
  @ApiProperty({ enum: SETTLEMENT_CLOSE_REASONS, nullable: true })
  closeReason!: SettlementCloseReason | null;
  @ApiProperty({ enum: SETTLEMENT_CHARGE_POLICIES }) chargePolicy!: SettlementChargePolicy;
  @ApiProperty({ format: 'date-time' }) chargeDueAt!: string;
  @ApiProperty({ format: 'date-time' }) payoutDueAt!: string;
  @ApiProperty({ enum: SETTLEMENT_PAYOUT_STATUSES }) payoutStatus!: SettlementPayoutStatus;
  @ApiProperty({ description: 'A game decided the shares: the RPS loser pays 100%.' })
  decidedByRps!: boolean;
  @ApiProperty({ description: 'The venue’s deposit, minor units.' }) depositAmount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class MySettlementChargeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) settlementId!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ nullable: true, type: String }) eventTitle!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty() sharePct!: number;
  @ApiProperty({ description: 'Minor units.' }) amount!: number;
  @ApiProperty({ enum: SETTLEMENT_CHARGE_STATUSES }) status!: SettlementChargeStatus;
  @ApiProperty() refundedAmount!: number;
  @ApiProperty({ format: 'date-time' }) dueAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) payBy!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) venueName!: string | null;
  @ApiProperty() payable!: boolean;
  @ApiProperty() decidedByRps!: boolean;
}

export class OrganizedSettlementResponse extends SettlementCommonResponse {
  @ApiProperty() collectedAmount!: number;
  @ApiProperty() openCharges!: number;
}

export class MySettlementsResponse {
  @ApiProperty({ type: [MySettlementChargeResponse] }) charges!: MySettlementChargeResponse[];
  @ApiProperty({ type: [OrganizedSettlementResponse] }) organized!: OrganizedSettlementResponse[];
}

export class SettlementPartyLineResponse {
  @ApiProperty({ format: 'uuid' }) chargeId!: string;
  @ApiProperty({ enum: ['organizer', 'participant'] }) party!: 'organizer' | 'participant';
  @ApiProperty() name!: string;
  @ApiProperty() sharePct!: number;
  @ApiProperty() amount!: number;
  @ApiProperty({ enum: SETTLEMENT_CHARGE_STATUSES }) status!: SettlementChargeStatus;
  @ApiProperty() refundedAmount!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) paidAt!: string | null;
}

export class EventSettlementResponse extends SettlementCommonResponse {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) venueBusinessId!: string | null;
  @ApiProperty({ nullable: true, type: String }) venueName!: string | null;
  @ApiProperty() collectedAmount!: number;
  @ApiProperty({ type: [SettlementPartyLineResponse] }) lines!: SettlementPartyLineResponse[];
  @ApiProperty() viewerIsOrganizer!: boolean;
}

export class PayLinkViewResponse {
  @ApiProperty({ format: 'uuid' }) chargeId!: string;
  @ApiProperty({ nullable: true, type: String }) eventTitle!: string | null;
  @ApiProperty({ nullable: true, type: String }) venueName!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) eventStartsAt!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty() amount!: number;
  @ApiProperty() sharePct!: number;
  @ApiProperty({ enum: SETTLEMENT_CHARGE_STATUSES }) status!: SettlementChargeStatus;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) payBy!: string | null;
  @ApiProperty() payable!: boolean;
}

export class PayIntentResponse {
  @ApiProperty({ format: 'uuid' }) chargeId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() amount!: number;
  @ApiProperty({ enum: ['requires_payment', 'processing', 'succeeded'] })
  status!: 'requires_payment' | 'processing' | 'succeeded';
  @ApiProperty({ nullable: true, type: String, description: 'For Stripe Elements; never logged.' })
  clientSecret!: string | null;
}

export class BusinessSettlementResponse extends SettlementCommonResponse {
  @ApiProperty() collectedAmount!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Collected less the settlement commission.',
  })
  payoutGross!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'The venue-booking commission.' })
  payoutFee!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'What was transferred.' })
  payoutAmount!: number | null;
  @ApiProperty({ description: 'A cancelled event’s deposit kept for the venue.' })
  retainedAmount!: number;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) paidOutAt!: string | null;
}

export class BusinessSettlementListResponse {
  @ApiProperty({ type: [BusinessSettlementResponse] }) items!: BusinessSettlementResponse[];
  @ApiProperty() total!: number;
}

export class AdminSettlementResponse extends SettlementCommonResponse {
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) organizerUserId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) venueBusinessId!: string | null;
  @ApiProperty({ nullable: true, type: String }) region!: string | null;
  @ApiProperty({ enum: ['commission_costshare', 'commission_rps'] })
  stream!: 'commission_costshare' | 'commission_rps';
  @ApiProperty() collectedAmount!: number;
  @ApiProperty() retainedAmount!: number;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) payoutTransactionId!:
    string | null;
  @ApiProperty() openDisputes!: number;
}

export class AdminSettlementChargeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['organizer', 'participant'] }) party!: 'organizer' | 'participant';
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) payerUserId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) participantId!: string | null;
  @ApiProperty() sharePct!: number;
  @ApiProperty() amount!: number;
  @ApiProperty() feeAmount!: number;
  @ApiProperty() refundedAmount!: number;
  @ApiProperty({ enum: SETTLEMENT_CHARGE_STATUSES }) status!: SettlementChargeStatus;
  @ApiProperty() attempts!: number;
  @ApiProperty({ nullable: true, type: String }) lastFailureCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) payBy!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) paidAt!: string | null;
}

export class AdminSettlementTransitionResponse {
  @ApiProperty({ enum: ['settlement', 'charge'] }) subject!: 'settlement' | 'charge';
  @ApiProperty({ format: 'uuid' }) subjectId!: string;
  @ApiProperty({ nullable: true, type: String }) from!: string | null;
  @ApiProperty() to!: string;
  @ApiProperty({ enum: ['user', 'admin', 'system', 'provider'] })
  actorType!: 'user' | 'admin' | 'system' | 'provider';
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
}

export class AdminSettlementActionsResponse {
  @ApiProperty() retryPayout!: boolean;
  @ApiProperty() releaseHold!: boolean;
  @ApiProperty() refund!: boolean;
  @ApiProperty() cancel!: boolean;
}

export class AdminSettlementDetailResponse {
  @ApiProperty({ type: AdminSettlementResponse }) settlement!: AdminSettlementResponse;
  @ApiProperty({ type: [AdminSettlementChargeResponse] }) charges!: AdminSettlementChargeResponse[];
  @ApiProperty({ type: [AdminSettlementTransitionResponse] })
  transitions!: AdminSettlementTransitionResponse[];
  @ApiProperty({ type: AdminSettlementActionsResponse }) actions!: AdminSettlementActionsResponse;
}

export class SettlementTotalsResponse {
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Agreed, minor units.' }) total!: number;
  @ApiProperty({ description: 'Held now: paid less refunded.' }) collected!: number;
  @ApiProperty({ description: 'Transferred to venues.' }) paidOut!: number;
  @ApiProperty() refunded!: number;
  @ApiProperty() count!: number;
}

export class AdminSettlementListResponse {
  @ApiProperty({ type: [AdminSettlementResponse] }) items!: AdminSettlementResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ type: [SettlementTotalsResponse] }) totals!: SettlementTotalsResponse[];
}
