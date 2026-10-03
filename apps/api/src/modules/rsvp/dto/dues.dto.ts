/**
 * The wire shapes of the dues routes (`RSVP-5`; P103a).
 *
 * The contracts are `GroupDuesPlanInputSchema`, `DuesWaiveInputSchema`,
 * `DuesRefundInputSchema` and the `*Schema`s in `@jeiger/contracts`'s `dues.ts`;
 * these are their class-validator and Swagger mirrors, `ticket.dto.ts`'s
 * arrangement — the DTO bounds the shape and the controller parses the zod
 * schema.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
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
} from 'class-validator';
import {
  DUES_CHARGE_STATUSES,
  DUES_INTERVALS,
  DUES_PAYOUT_STATUSES,
  DUES_TRIAL_DAYS_CEILING,
  GROUP_DUES_PLAN_STATUSES,
  MEMBER_DUES_STATUSES,
  type DuesChargeStatus,
  type DuesInterval,
  type DuesPayoutStatus,
  type GroupDuesPlanStatus,
  type MemberDuesStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class DuesGroupParamDto {
  @ApiProperty({ format: 'uuid', description: 'The group.' })
  @IsUUID('4')
  groupId!: string;
}

export class DuesMemberParamDto extends DuesGroupParamDto {
  @ApiProperty({ format: 'uuid', description: 'The member’s dues.' })
  @IsUUID('4')
  duesId!: string;
}

export class DuesChargeParamDto extends DuesGroupParamDto {
  @ApiProperty({ format: 'uuid', description: 'One billed period.' })
  @IsUUID('4')
  chargeId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class GroupDuesPlanDto {
  @ApiProperty({ minimum: 1, description: 'Minor units per period.' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiProperty({ example: 'CAD' })
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ enum: DUES_INTERVALS })
  @IsIn([...DUES_INTERVALS])
  interval!: DuesInterval;

  @ApiPropertyOptional({ minimum: 0, maximum: DUES_TRIAL_DAYS_CEILING, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(DUES_TRIAL_DAYS_CEILING)
  trialDays?: number;
}

export class DuesWaiveDto {
  @ApiProperty({
    maxLength: 500,
    description: 'Why — kept for the organizer, never sent to the member.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note!: string;
}

export class DuesRefundDto {
  @ApiProperty({ maxLength: 200, description: 'Why, for the audit log.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  reason!: string;
}

/* ------------------------------------------------------------------ queries */

export class AdminDuesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  groupId?: string;

  @ApiPropertyOptional({ enum: DUES_CHARGE_STATUSES })
  @IsOptional()
  @IsIn([...DUES_CHARGE_STATUSES])
  status?: DuesChargeStatus;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/* ---------------------------------------------------------------- responses */

export class GroupDuesPlanResponse {
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ enum: GROUP_DUES_PLAN_STATUSES }) status!: GroupDuesPlanStatus;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: DUES_INTERVALS }) interval!: DuesInterval;
  @ApiProperty() trialDays!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DuesChargeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: DUES_CHARGE_STATUSES }) status!: DuesChargeStatus;
  @ApiProperty({ format: 'date-time' }) periodStart!: string;
  @ApiProperty({ format: 'date-time' }) periodEnd!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'The dues — the organizer’s money.' }) amountMinor!: number;
  @ApiProperty({ description: 'The dues fee JEIGER charged on top.' }) feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) nextRetryAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class MemberDuesResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ enum: MEMBER_DUES_STATUSES }) status!: MemberDuesStatus;
  @ApiProperty({ enum: DUES_INTERVALS }) interval!: DuesInterval;
  @ApiProperty() currency!: string;
  @ApiProperty() feeExempt!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  currentPeriodStart!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  currentPeriodEnd!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) trialEndsAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'The next renewal — or, while a declined period is retried, the next retry.',
  })
  nextChargeAt!: string | null;
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty({ type: DuesChargeResponse, nullable: true }) openCharge!: DuesChargeResponse | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class DuesAmountLimitsResponse {
  @ApiProperty() minMinor!: number;
  @ApiProperty() maxMinor!: number;
}

export class DuesPlanRulesResponse {
  @ApiProperty({ isArray: true, enum: DUES_INTERVALS }) intervals!: DuesInterval[];
  @ApiProperty() trialMaxDays!: number;
  @ApiProperty({
    type: DuesAmountLimitsResponse,
    nullable: true,
    description: '`dues.amount_limits`; null when unset — no bound.',
  })
  amountLimits!: DuesAmountLimitsResponse | null;
  @ApiProperty({
    description: 'Whether the Primary Organizer can be paid (else the plan write refuses).',
  })
  payoutsReady!: boolean;
}

export class DuesPriceResponse {
  @ApiProperty({ example: 'GBP' }) currency!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty({ description: 'The `dues_fee` on top; 0 with `feeExempt`.' }) feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() feeExempt!: boolean;
}

export class GroupDuesViewResponse {
  @ApiProperty({ type: GroupDuesPlanResponse, nullable: true }) plan!: GroupDuesPlanResponse | null;
  @ApiProperty({ type: MemberDuesResponse, nullable: true }) mine!: MemberDuesResponse | null;
  @ApiProperty() trialAvailable!: boolean;
  @ApiProperty({
    type: DuesPriceResponse,
    nullable: true,
    description: 'One period for the caller, fee included, as it would be charged now.',
  })
  price!: DuesPriceResponse | null;
}

export class DuesPaymentResponse {
  @ApiProperty({ type: MemberDuesResponse }) dues!: MemberDuesResponse;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Present when the card needs the member (3-D Secure) to finish the payment.',
  })
  clientSecret!: string | null;
}

export class GroupDuesMemberRowResponse {
  @ApiProperty({ format: 'uuid' }) duesId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) userId!: string | null;
  @ApiProperty({ type: String, nullable: true }) memberName!: string | null;
  @ApiProperty({ enum: MEMBER_DUES_STATUSES }) status!: MemberDuesStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidThrough!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) nextChargeAt!: string | null;
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty() unpaidMinor!: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) openChargeId!: string | null;
}

export class GroupDuesChargeRowResponse extends DuesChargeResponse {
  @ApiProperty({ format: 'uuid' }) duesId!: string;
  @ApiProperty({ type: String, nullable: true }) memberName!: string | null;
  @ApiProperty({ enum: DUES_PAYOUT_STATUSES }) payoutStatus!: DuesPayoutStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) payoutDueAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidOutAt!: string | null;
}

export class GroupDuesSummaryResponse {
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ type: GroupDuesPlanResponse, nullable: true }) plan!: GroupDuesPlanResponse | null;
  @ApiProperty({ type: String, nullable: true }) currency!: string | null;
  @ApiProperty({ description: 'Dues collected, net of refunds. Not the dues fee.' })
  collectedMinor!: number;
  @ApiProperty({ description: 'Dues fees JEIGER took. Not the organizer’s money.' })
  feeMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() unpaidMinor!: number;
  @ApiProperty() paidOutMinor!: number;
  @ApiProperty() awaitingPayoutMinor!: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    description: 'Members by dues status.',
  })
  counts!: Record<MemberDuesStatus, number>;
  @ApiProperty({ type: [GroupDuesMemberRowResponse] }) members!: GroupDuesMemberRowResponse[];
  @ApiProperty({ type: [GroupDuesChargeRowResponse] }) charges!: GroupDuesChargeRowResponse[];
}

export class AdminDuesChargeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) duesId!: string;
  @ApiProperty({ format: 'uuid' }) groupId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) payerUserId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) payeeUserId!: string | null;
  @ApiProperty({ enum: DUES_CHARGE_STATUSES }) status!: DuesChargeStatus;
  @ApiProperty({ format: 'date-time' }) periodStart!: string;
  @ApiProperty({ format: 'date-time' }) periodEnd!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ enum: DUES_PAYOUT_STATUSES }) payoutStatus!: DuesPayoutStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidOutAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AdminDuesChargeListResponse {
  @ApiProperty({ type: [AdminDuesChargeResponse] }) items!: AdminDuesChargeResponse[];
  @ApiProperty() total!: number;
}
