/**
 * The wire shapes of the fundraising routes (`RSVP-5`; P103b).
 *
 * The contracts are `FundraisingCampaignInputSchema`, `DonationInputSchema`,
 * `PledgeInputSchema`, `DonationRefundInputSchema` and the `*Schema`s in
 * `@jeiger/contracts`'s `fundraising.ts`; these are their class-validator and
 * Swagger mirrors, `dues.dto.ts`'s arrangement — the DTO bounds the shape and
 * the controller parses the zod schema.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  DONATION_STATUSES,
  FUNDRAISING_CAMPAIGN_STATUSES,
  FUNDRAISING_PAYOUT_BLOCKS,
  FUNDRAISING_PAYOUT_STATUSES,
  PLEDGE_STATUSES,
  type DonationStatus,
  type FundraisingCampaignStatus,
  type FundraisingPayoutBlock,
  type FundraisingPayoutStatus,
  type PledgeStatus,
} from '@jeiger/contracts';

import { RsvpEventParamDto } from './rsvp.dto.js';

/* -------------------------------------------------------------- parameters */

export class DonationParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'One donation.' })
  @IsUUID('4')
  donationId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class FundraisingCampaignDto {
  @ApiProperty({ minimum: 1, description: 'The goal, in minor units.' })
  @IsInt()
  @Min(1)
  goalMinor!: number;

  @ApiProperty({ example: 'CAD' })
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ format: 'date-time', description: 'Donations are taken until this instant.' })
  @IsISO8601({ strict: true })
  deadline!: string;
}

export class DonationDto {
  @ApiProperty({ minimum: 1, description: 'The gift, in minor units. The fee is added on top.' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiPropertyOptional({
    default: false,
    description: 'Leave my name off the donor list — for everybody, the organizer included.',
  })
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  @ApiPropertyOptional({ format: 'uuid', description: 'Your own open pledge this gift keeps.' })
  @IsOptional()
  @IsUUID('4')
  pledgeId?: string;
}

export class PledgeDto {
  @ApiProperty({ minimum: 1, description: 'The amount promised, in minor units.' })
  @IsInt()
  @Min(1)
  amountMinor!: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;
}

export class DonationRefundDto {
  @ApiProperty({ maxLength: 200, description: 'Why, for the audit log.' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  reason!: string;
}

/* ------------------------------------------------------------------ queries */

export class DonorListQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

export class AdminDonationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;

  @ApiPropertyOptional({ enum: DONATION_STATUSES })
  @IsOptional()
  @IsIn([...DONATION_STATUSES])
  status?: DonationStatus;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/* ---------------------------------------------------------------- responses */

export class FundraisingTotalsResponse {
  @ApiProperty() goalMinor!: number;
  @ApiProperty({ description: 'Gifts collected, net of refunds. Never the fee.' })
  raisedMinor!: number;
  @ApiProperty() remainingMinor!: number;
  @ApiProperty({ description: 'Of the goal, rounded down; above 100 once it is passed.' })
  percent!: number;
  @ApiProperty() goalReached!: boolean;
  @ApiProperty() donorCount!: number;
  @ApiProperty() donationCount!: number;
  @ApiProperty({ description: 'Open pledges only.' }) pledgedMinor!: number;
  @ApiProperty() pledgeCount!: number;
}

export class FundraisingCampaignResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: FUNDRAISING_CAMPAIGN_STATUSES }) status!: FundraisingCampaignStatus;
  @ApiProperty() goalMinor!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'date-time' }) deadline!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({ type: FundraisingTotalsResponse }) totals!: FundraisingTotalsResponse;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DonationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: DONATION_STATUSES }) status!: DonationStatus;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'The gift — the organizer’s money.' }) amountMinor!: number;
  @ApiProperty({ description: 'The donation fee JEIGER charged on top.' }) feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() anonymous!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) pledgeId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class PledgeResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: PLEDGE_STATUSES }) status!: PledgeStatus;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() anonymous!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  fulfilledDonationId!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class FundraisingMineResponse {
  @ApiProperty({ type: [DonationResponse] }) donations!: DonationResponse[];
  @ApiProperty({ type: PledgeResponse, nullable: true }) pledge!: PledgeResponse | null;
}

export class FundraisingViewResponse {
  @ApiProperty({ type: FundraisingCampaignResponse, nullable: true })
  campaign!: FundraisingCampaignResponse | null;
  @ApiProperty() canDonate!: boolean;
  @ApiProperty({ type: FundraisingMineResponse, nullable: true })
  mine!: FundraisingMineResponse | null;
}

export class DonorListEntryResponse {
  @ApiProperty({ type: String, nullable: true, description: 'Absent for an anonymous donor.' })
  displayName!: string | null;
  @ApiProperty() anonymous!: boolean;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
}

export class DonorListResponse {
  @ApiProperty({ type: [DonorListEntryResponse] }) items!: DonorListEntryResponse[];
  @ApiProperty() total!: number;
}

export class DonationCheckoutResponse {
  @ApiProperty({ type: DonationResponse }) donation!: DonationResponse;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The Stripe Elements client secret the donor’s card is confirmed with.',
  })
  clientSecret!: string | null;
}

export class FundraisingDonationRowResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: DONATION_STATUSES }) status!: DonationStatus;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() anonymous!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Absent for an anonymous donor.' })
  donorName!: string | null;
}

export class FundraisingPledgeRowResponse extends PledgeResponse {
  @ApiProperty({ type: String, nullable: true, description: 'Absent for an anonymous pledger.' })
  pledgerName!: string | null;
}

export class FundraisingPayoutResponse {
  @ApiProperty({ enum: FUNDRAISING_PAYOUT_STATUSES }) status!: FundraisingPayoutStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) dueAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidOutAt!: string | null;
  @ApiProperty({ type: Number, nullable: true }) amountMinor!: number | null;
  @ApiProperty({ enum: FUNDRAISING_PAYOUT_BLOCKS, nullable: true })
  blockedReason!: FundraisingPayoutBlock | null;
}

export class FundraisingSummaryResponse {
  @ApiProperty({ type: FundraisingCampaignResponse }) campaign!: FundraisingCampaignResponse;
  @ApiProperty({ description: 'Donation fees JEIGER took. Not the organizer’s money.' })
  feeMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() chargedBackMinor!: number;
  @ApiProperty() pendingMinor!: number;
  @ApiProperty({ type: FundraisingPayoutResponse }) payout!: FundraisingPayoutResponse;
  @ApiProperty({ type: [FundraisingDonationRowResponse] })
  donations!: FundraisingDonationRowResponse[];
  @ApiProperty({ type: [FundraisingPledgeRowResponse] }) pledges!: FundraisingPledgeRowResponse[];
}

export class AdminDonationResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) donorUserId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) payeeUserId!: string | null;
  @ApiProperty({ enum: DONATION_STATUSES }) status!: DonationStatus;
  @ApiProperty() anonymous!: boolean;
  @ApiProperty() currency!: string;
  @ApiProperty() amountMinor!: number;
  @ApiProperty() feeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) pledgeId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AdminDonationListResponse {
  @ApiProperty({ type: [AdminDonationResponse] }) items!: AdminDonationResponse[];
  @ApiProperty() total!: number;
}
