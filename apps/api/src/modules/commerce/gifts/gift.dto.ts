/**
 * `/gifts`, `/me/gifts`, `/businesses/:businessId/gifts` and `/admin/gifts`
 * shapes (P76 · `HOME-5`, `COL-2`). The contracts schemas in `gifts.ts` are the
 * wire truth; these classes are what the global `ValidationPipe` and Swagger
 * read. The recipient is a discriminated union, which class-validator cannot
 * state exactly, so the controller also parses the body with
 * `GiftCreateRequestSchema` (`.strict()` per kind) — a field that belongs to
 * another kind is refused rather than ignored.
 */

import {
  GIFT_PAYABLE_QUERY_MAX,
  GIFT_PAYOUT_STATUSES,
  GIFT_RECIPIENT_KINDS,
  GIFT_STATUSES,
  type GiftPayoutStatus,
  type GiftRecipientKind,
  type GiftStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

/* ------------------------------------------------------------ requests */

export class GiftRecipientDto {
  @ApiProperty({ enum: GIFT_RECIPIENT_KINDS })
  @IsIn(GIFT_RECIPIENT_KINDS)
  kind!: GiftRecipientKind;

  @ApiPropertyOptional({ format: 'uuid', description: '`kind: "user"` — the account.' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ description: '`kind: "email"`.' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ description: '`kind: "phone"` — E.164.' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({ format: 'uuid', description: '`kind: "wishlist"` — the shared list.' })
  @IsOptional()
  @IsUUID()
  collectionId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: '`kind: "wishlist"` — the item on it.' })
  @IsOptional()
  @IsUUID()
  itemId?: string;
}

export class GiftCreateDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'TASK-294: the combination gifted. Required when the product has variants ' +
      '(422 `variant_required`); a sold-out or archived one is 422 `variant_unavailable`.',
  })
  @IsOptional()
  @IsUUID()
  variantId?: string | null;

  @ApiProperty({ type: GiftRecipientDto })
  @ValidateNested()
  @Type(() => GiftRecipientDto)
  recipient!: GiftRecipientDto;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'A saved method’s id, charged at once. Omitted, the answer carries a client secret for Stripe Elements.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;
}

export class GiftQuoteQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'TASK-294: the combination to price; required when the product has variants.',
  })
  @IsOptional()
  @IsUUID()
  variantId?: string;
}

/** P84a · `GET /gifts/suggestions`. See `GiftSuggestionRequest` for why one id. */
export class GiftSuggestionsQueryDto {
  @ApiProperty({ format: 'uuid', description: 'Whose public wishlist and interests to read.' })
  @IsUUID()
  recipientUserId!: string;
}

export class GiftSuggestionResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty({ description: 'One line, in the model’s words.' }) why!: string;
}

export class GiftSuggestionsResponse {
  @ApiProperty({
    description:
      'False for every refusal alike — AI off, unflagged, no registered prompt, refused, too ' +
      'slow, or nothing publicly readable about the recipient. Nothing is charged either way.',
  })
  available!: boolean;

  @ApiProperty({ type: [GiftSuggestionResponse] })
  items!: GiftSuggestionResponse[];
}

export class GiftRedeemDto {
  @ApiProperty({
    description: 'The code as the recipient shows it; case, spaces and hyphens are ignored.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  code!: string;
}

export class GiftListQueryDto {
  @ApiPropertyOptional({ enum: GIFT_STATUSES })
  @IsOptional()
  @IsIn(GIFT_STATUSES)
  status?: GiftStatus;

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

export class AdminGiftListQueryDto extends GiftListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

/**
 * TASK-193 · `GET /gifts/payable-businesses?businessId=…&businessId=…`. The
 * wrap: one repeated parameter arrives as a string, and an array field
 * without it refuses a single `?businessId=` (P55's finding).
 */
export class GiftPayableQueryDto {
  @ApiProperty({ type: [String], format: 'uuid', maxItems: GIFT_PAYABLE_QUERY_MAX })
  @Transform(({ value }: { value: unknown }) => (Array.isArray(value) ? value : [value]))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GIFT_PAYABLE_QUERY_MAX)
  @IsUUID('all', { each: true })
  businessId!: string[];
}

/* ----------------------------------------------------------- responses */

export class GiftPayableBusinessesResponse {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    nullable: true,
    description:
      'The asked businesses that can be paid for a gift. `null` is unknown (`gift_payable_shops` ' +
      'off): draw Gift this as before. A list that leaves one out disables its Gift this (q1302).',
  })
  payableBusinessIds!: string[] | null;
}

export class GiftQuoteResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productName!: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true, type: String })
  variantId?: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, example: 'Navy / M' })
  variantLabel?: string | null;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty({ example: 'GBP' }) currency!: string;
  @ApiProperty({ description: 'Minor units.' }) price!: number;
  @ApiProperty({ description: 'The gift fee, minor units, charged on top.' }) giftFee!: number;
  @ApiProperty({ description: 'What the card is charged, minor units.' }) total!: number;
  @ApiProperty() expiresInDays!: number;
}

export class GiftPurchaseResponse {
  @ApiProperty({ format: 'uuid' }) giftId!: string;
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: ['pending', 'requires_action', 'succeeded', 'cancelled'] })
  status!: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  @ApiProperty({ nullable: true, type: String }) clientSecret!: string | null;
  @ApiProperty({ type: GiftQuoteResponse }) quote!: GiftQuoteResponse;
}

class GiftCommonResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty() businessName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: GIFT_STATUSES }) status!: GiftStatus;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) redeemedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() price!: number;
  /** TASK-294: the combination bought ("Navy / M"); absent for a product without variants. */
  @ApiPropertyOptional({ example: 'Navy / M' }) variantLabel?: string;
}

export class SentGiftResponse extends GiftCommonResponse {
  @ApiProperty() giftFee!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ enum: GIFT_RECIPIENT_KINDS }) recipientKind!: GiftRecipientKind;
  @ApiProperty() recipientLabel!: string;
  @ApiProperty() cancellable!: boolean;
}

export class ReceivedGiftResponse extends GiftCommonResponse {
  @ApiProperty() fromWishlist!: boolean;
  @ApiProperty({ nullable: true, type: String }) senderName!: string | null;
}

export class SentGiftListResponse {
  @ApiProperty({ type: [SentGiftResponse] }) items!: SentGiftResponse[];
}

export class ReceivedGiftListResponse {
  @ApiProperty({ type: [ReceivedGiftResponse] }) items!: ReceivedGiftResponse[];
}

export class GiftCodeRevealResponse {
  @ApiProperty({ format: 'uuid' }) giftId!: string;
  @ApiProperty({
    example: 'K7Q2-9MZX-4TRB',
    description: 'Shown once; issuing another retires it.',
  })
  code!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}

export class BusinessGiftResponse extends GiftCommonResponse {
  @ApiProperty() commission!: number;
  @ApiProperty({ description: 'What this business is paid: price less commission.' })
  payout!: number;
  @ApiProperty({ enum: GIFT_PAYOUT_STATUSES }) payoutStatus!: GiftPayoutStatus;
}

export class BusinessGiftListResponse {
  @ApiProperty({ type: [BusinessGiftResponse] }) items!: BusinessGiftResponse[];
  @ApiProperty() total!: number;
}

export class AdminGiftResponse extends BusinessGiftResponse {
  @ApiProperty() giftFee!: number;
  @ApiProperty() breakageAmount!: number;
  @ApiProperty({ nullable: true, type: String }) region!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) senderId!: string | null;
  @ApiProperty({ enum: GIFT_RECIPIENT_KINDS }) recipientKind!: GiftRecipientKind;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) recipientUserId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) transactionId!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' }) payoutTransactionId!:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'The refund row; null on a refunded gift means the refund has not gone through.',
  })
  refundTransactionId!: string | null;
}

export class GiftTotalsResponse {
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Charged for paid gifts, minor units.' }) gmv!: number;
  @ApiProperty({ description: 'Kept by breakage, minor units.' }) breakage!: number;
  @ApiProperty() count!: number;
}

export class AdminGiftListResponse {
  @ApiProperty({ type: [AdminGiftResponse] }) items!: AdminGiftResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ type: [GiftTotalsResponse] }) totals!: GiftTotalsResponse[];
}
