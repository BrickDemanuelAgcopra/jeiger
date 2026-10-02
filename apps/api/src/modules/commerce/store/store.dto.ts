/**
 * The store routes' wire (P78). Validated twice, on purpose: these classes
 * satisfy the global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`) and
 * describe the route to OpenAPI; the controller then parses the body with the
 * `.strict()` contracts schema, which is what knows that an Apple body carries
 * a signed transaction and nothing else — a union `class-validator` states only
 * approximately.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  BILLING_STORES,
  PLAN_INTERVALS,
  STORE_ENVIRONMENTS,
  STORE_PURCHASE_OUTCOMES,
  STORE_REFUSAL_CODES,
  STORE_RESTORE_MAX,
  SUBSCRIPTION_STATUSES,
  type BillingStore,
} from '@jeiger/contracts';

export class StoreQueryDto {
  @ApiProperty({ enum: BILLING_STORES })
  @IsIn(BILLING_STORES)
  store!: BillingStore;
}

export class StorePurchaseDto {
  @ApiProperty({ enum: BILLING_STORES })
  @IsIn(BILLING_STORES)
  store!: BillingStore;

  @ApiPropertyOptional({ description: 'Apple: the StoreKit 2 signed transaction (JWS).' })
  @ValidateIf((body: StorePurchaseDto) => body.store === 'apple')
  @IsString()
  @MaxLength(32_768)
  signedTransaction?: string;

  @ApiPropertyOptional({ description: 'Google: the product id the purchase was made for.' })
  @ValidateIf((body: StorePurchaseDto) => body.store === 'google')
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  productId?: string;

  @ApiPropertyOptional({ description: 'Google: the purchase token Play returned.' })
  @ValidateIf((body: StorePurchaseDto) => body.store === 'google')
  @IsString()
  @MinLength(1)
  @MaxLength(4_096)
  purchaseToken?: string;
}

export class GoogleRestoreItemDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) productId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(4_096) purchaseToken!: string;
}

export class StoreRestoreDto {
  @ApiProperty({ enum: BILLING_STORES })
  @IsIn(BILLING_STORES)
  store!: BillingStore;

  @ApiPropertyOptional({
    type: [String],
    description: 'Apple: every signed transaction StoreKit reports.',
  })
  @ValidateIf((body: StoreRestoreDto) => body.store === 'apple')
  @IsArray()
  @ArrayMaxSize(STORE_RESTORE_MAX)
  @IsString({ each: true })
  @MaxLength(32_768, { each: true })
  signedTransactions?: string[];

  @ApiPropertyOptional({
    type: [GoogleRestoreItemDto],
    description: 'Google: every purchase Play reports.',
  })
  @ValidateIf((body: StoreRestoreDto) => body.store === 'google')
  @IsArray()
  @ArrayMaxSize(STORE_RESTORE_MAX)
  @ValidateNested({ each: true })
  @Type(() => GoogleRestoreItemDto)
  purchases?: GoogleRestoreItemDto[];
}

class StoreCatalogPlanResponse {
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['consumer', 'business', 'organizer'] }) audience!: string;
  @ApiProperty({ enum: PLAN_INTERVALS }) interval!: string;
  @ApiProperty() productId!: string;
}

class StoreCatalogPackResponse {
  @ApiProperty() sku!: string;
  @ApiProperty({ enum: ['superswipe', 'spotlight', 'note'] }) kind!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty() productId!: string;
}

export class StoreCatalogResponse {
  @ApiProperty({ enum: BILLING_STORES }) store!: BillingStore;
  @ApiProperty({ type: [StoreCatalogPlanResponse] }) plans!: StoreCatalogPlanResponse[];
  @ApiProperty({ type: [StoreCatalogPackResponse] }) packs!: StoreCatalogPackResponse[];
}

export class StoreAccountTokenResponse {
  @ApiProperty({ format: 'uuid' }) appAccountToken!: string;
}

class StorePurchaseSubscriptionResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) planId!: string;
  @ApiProperty({ enum: SUBSCRIPTION_STATUSES }) status!: string;
  @ApiProperty({ nullable: true }) currentPeriodEnd!: string | null;
  @ApiProperty() autoRenew!: boolean;
}

class StorePurchaseConsumableResponse {
  @ApiProperty() sku!: string;
  @ApiProperty({ enum: ['superswipe', 'spotlight', 'note'] }) kind!: string;
  @ApiProperty() quantity!: number;
}

/** P102b · the coin pack a `coins` purchase was. */
class StorePurchaseCoinsResponse {
  @ApiProperty() pack!: string;
  @ApiProperty() coins!: number;
}

export class StorePurchaseResponse {
  @ApiProperty({ enum: BILLING_STORES }) store!: BillingStore;
  @ApiProperty() productId!: string;
  @ApiProperty({ enum: ['subscription', 'consumable', 'coins'] }) kind!: string;
  @ApiProperty({ enum: STORE_PURCHASE_OUTCOMES }) outcome!: string;
  @ApiProperty({ enum: STORE_ENVIRONMENTS }) environment!: string;
  @ApiProperty({ type: StorePurchaseSubscriptionResponse, nullable: true })
  subscription!: StorePurchaseSubscriptionResponse | null;
  @ApiProperty({ type: StorePurchaseConsumableResponse, nullable: true })
  consumable!: StorePurchaseConsumableResponse | null;
  @ApiProperty({ type: StorePurchaseCoinsResponse, nullable: true })
  coins!: StorePurchaseCoinsResponse | null;
  @ApiProperty({
    description:
      'Whether the phone may finish the transaction with the store now. False only for a pending purchase.',
  })
  finish!: boolean;
}

class StoreRestoreRefusalResponse {
  @ApiProperty() index!: number;
  @ApiProperty({ enum: STORE_REFUSAL_CODES }) code!: string;
}

export class StoreRestoreResponse {
  @ApiProperty({ type: [StorePurchaseResponse] }) items!: StorePurchaseResponse[];
  @ApiProperty({ type: [StoreRestoreRefusalResponse] }) refused!: StoreRestoreRefusalResponse[];
}

class StoreParityPriceResponse {
  @ApiProperty() amount!: number;
  @ApiProperty() currency!: string;
}

class StoreParityRowResponse {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: BILLING_STORES }) store!: BillingStore;
  @ApiProperty() productId!: string;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ type: StoreParityPriceResponse }) charged!: StoreParityPriceResponse;
  @ApiProperty({ type: StoreParityPriceResponse, nullable: true })
  catalogue!: StoreParityPriceResponse | null;
  @ApiProperty() createdAt!: string;
}

export class StoreParityListResponse {
  @ApiProperty({ type: [StoreParityRowResponse] }) items!: StoreParityRowResponse[];
}
