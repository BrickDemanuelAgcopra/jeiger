/**
 * The wire shapes of the ticketing routes (`RSVP-4`; P86b).
 *
 * The contracts are `TicketTierInputSchema`, `TicketPromoInputSchema`,
 * `TicketOrderInputSchema` and the `*Schema`s in `@jeiger/contracts`; these are
 * their class-validator and Swagger mirrors, the `waitlist.dto.ts`
 * arrangement — the DTO bounds the shape and the controller parses the zod
 * schema, which carries the cross-field rules (an early bird needs a deadline,
 * a percentage cannot exceed 100%).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  COUPON_KINDS,
  TICKET_ORDER_STATUSES,
  TICKET_TIER_STATUSES,
  type CouponKind,
  type TicketOrderStatus,
  type TicketTierStatus,
} from '@jeiger/contracts';

import { RsvpEventParamDto } from './rsvp.dto.js';

/* -------------------------------------------------------------- parameters */

export class TicketTierParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'The ticket tier.' })
  @IsUUID('4')
  tierId!: string;
}

export class TicketPromoParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'The promo code.' })
  @IsUUID('4')
  promoId!: string;
}

export class TicketOrderParamDto {
  @ApiProperty({ format: 'uuid', description: 'The ticket order.' })
  @IsUUID('4')
  orderId!: string;
}

export class EventTicketOrderParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'The ticket order.' })
  @IsUUID('4')
  orderId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class TicketTierDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2_000 })
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  description?: string | null;

  @ApiProperty({ minimum: 0, description: 'Minor units of the event’s currency.' })
  @IsInt()
  @Min(0)
  priceMinor!: number;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  earlyBirdPriceMinor?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  earlyBirdUntil?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'How many this tier may sell. Null is whatever the event’s capacity allows.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  maxPerOrder?: number;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  salesStartAt?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  salesEndAt?: string | null;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  position?: number;

  @ApiPropertyOptional({ enum: TICKET_TIER_STATUSES, default: 'draft' })
  @IsOptional()
  @IsIn([...TICKET_TIER_STATUSES])
  status?: TicketTierStatus;
}

export class TicketPromoDto {
  @ApiProperty({ minLength: 3, maxLength: 48, description: 'Letters, digits, `-` and `_`.' })
  @IsString()
  @MinLength(3)
  @MaxLength(48)
  code!: string;

  @ApiProperty({ enum: COUPON_KINDS })
  @IsIn([...COUPON_KINDS])
  kind!: CouponKind;

  @ApiProperty({
    minimum: 1,
    description: 'Basis points for `pct` (≤ 10 000), minor units for `fixed`.',
  })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  value!: number;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxRedemptions?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  maxPerUser?: number;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Tiers this code applies to. Empty means every tier on the event.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  tierIds?: string[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class TicketOrderLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  tierId!: string;

  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  quantity!: number;
}

export class TicketOrderDto {
  @ApiProperty({ type: [TicketOrderLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TicketOrderLineDto)
  lines!: TicketOrderLineDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Applied if it is good; the quote carries the rejection if it is not.',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(48)
  promoCode?: string | null;
}

export class TicketRefundDto {
  @ApiPropertyOptional({ maxLength: 200, description: 'Why, for the append-only transition log.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/* ------------------------------------------------------------------ queries */

export class AdminTicketQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  buyerUserId?: string;

  @ApiPropertyOptional({ enum: TICKET_ORDER_STATUSES, isArray: true })
  /*
   * A repeated query parameter arrives as a **string** when there is one of it
   * (the P55 finding), so an array field needs the wrapper before the array
   * validators see it.
   */
  @Transform(({ value }) => (value === undefined ? undefined : [value].flat()))
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(TICKET_ORDER_STATUSES.length)
  @IsIn([...TICKET_ORDER_STATUSES], { each: true })
  status?: TicketOrderStatus[];

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @Transform(({ value }) => (value === undefined ? undefined : Number(value)))
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/* ---------------------------------------------------------------- responses */

export class TicketTierResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty() priceMinor!: number;
  @ApiProperty({ type: Number, nullable: true }) earlyBirdPriceMinor!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  earlyBirdUntil!: string | null;
  @ApiProperty({ type: Number, nullable: true }) quantity!: number | null;
  @ApiProperty() maxPerOrder!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) salesStartAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) salesEndAt!: string | null;
  @ApiProperty() position!: number;
  @ApiProperty({ enum: TICKET_TIER_STATUSES }) status!: TicketTierStatus;
  @ApiProperty({ description: 'Settled tickets plus the places live holds are keeping.' })
  soldCount!: number;
  @ApiProperty({ type: Number, nullable: true }) remaining!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class TicketPromoResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: COUPON_KINDS }) kind!: CouponKind;
  @ApiProperty() value!: number;
  @ApiProperty({ type: Number, nullable: true }) maxRedemptions!: number | null;
  @ApiProperty() maxPerUser!: number;
  @ApiProperty() redeemedCount!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) startsAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ type: [String] }) tierIds!: string[];
  @ApiProperty() active!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class TicketQuoteLineResponse {
  @ApiProperty({ format: 'uuid' }) tierId!: string;
  @ApiProperty() tierName!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty() unitPriceMinor!: number;
  @ApiProperty() earlyBird!: boolean;
  @ApiProperty() lineMinor!: number;
}

export class TicketQuoteResponse {
  @ApiProperty() currency!: string;
  @ApiProperty({ type: [TicketQuoteLineResponse] }) lines!: TicketQuoteLineResponse[];
  @ApiProperty() quantity!: number;
  @ApiProperty() subtotalMinor!: number;
  @ApiProperty() discountMinor!: number;
  @ApiProperty({ description: 'The ticket_fee stream, resolved on the discounted subtotal.' })
  serviceFeeMinor!: number;
  @ApiProperty({ description: 'Whether fee.exempt waived the service fee for this buyer.' })
  feeExempt!: boolean;
  @ApiProperty() totalMinor!: number;
  @ApiProperty({ type: String, nullable: true }) promoCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) promoRejection!: string | null;
}

export class TicketOrderResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: String, nullable: true }) eventTitle!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  eventStartsAt!: string | null;
  @ApiProperty({ enum: TICKET_ORDER_STATUSES }) status!: TicketOrderStatus;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: [TicketQuoteLineResponse] }) lines!: TicketQuoteLineResponse[];
  @ApiProperty() quantity!: number;
  @ApiProperty() subtotalMinor!: number;
  @ApiProperty() discountMinor!: number;
  @ApiProperty() serviceFeeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty({ type: String, nullable: true }) promoCode!: string | null;
  @ApiProperty() feeExempt!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  holdExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class TicketCheckoutResponse {
  @ApiProperty({ type: TicketOrderResponse }) order!: TicketOrderResponse;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'What Stripe Elements confirms the payment with.',
  })
  clientSecret!: string | null;
}

export class TicketSalesRowResponse {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({ type: String, nullable: true }) buyerName!: string | null;
  @ApiProperty({ enum: TICKET_ORDER_STATUSES }) status!: TicketOrderStatus;
  @ApiProperty() quantity!: number;
  @ApiProperty() subtotalMinor!: number;
  @ApiProperty() discountMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty({ type: String, nullable: true }) promoCode!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class TicketSalesResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() ticketsSold!: number;
  @ApiProperty({ description: 'Face value of settled orders, after discounts and refunds.' })
  grossMinor!: number;
  @ApiProperty({ description: 'Service fees buyers paid. Not the organizer money.' })
  serviceFeeMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty() pendingOrders!: number;
  @ApiProperty() disputedOrders!: number;
  @ApiProperty() payoutStatus!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Null until a transfer has been recorded, never a zero that reads as nothing.',
  })
  payoutMinor!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) payoutDueAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidOutAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) payoutBlockedReason!: string | null;
  @ApiProperty({ type: [TicketSalesRowResponse] }) rows!: TicketSalesRowResponse[];
}

export class AdminTicketOrderResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: String, nullable: true }) eventTitle!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) buyerUserId!: string | null;
  @ApiProperty({ enum: TICKET_ORDER_STATUSES }) status!: TicketOrderStatus;
  @ApiProperty() currency!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty() subtotalMinor!: number;
  @ApiProperty() discountMinor!: number;
  @ApiProperty() serviceFeeMinor!: number;
  @ApiProperty() totalMinor!: number;
  @ApiProperty() refundedMinor!: number;
  @ApiProperty({ type: String, nullable: true }) promoCode!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) paidAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class AdminTicketOrderListResponse {
  @ApiProperty({ type: [AdminTicketOrderResponse] }) items!: AdminTicketOrderResponse[];
  @ApiProperty() total!: number;
}
