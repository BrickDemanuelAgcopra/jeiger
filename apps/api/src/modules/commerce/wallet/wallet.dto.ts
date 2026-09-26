/**
 * `/me/wallet` and `/admin/consumables` shapes (P68 · `PAY-2`). The contracts
 * schemas in `@jeiger/contracts/wallet` are the wire truth; these classes are
 * what the global `ValidationPipe` and Swagger read, and the unit suite
 * checks the two agree.
 */

import {
  CONSUMABLE_KINDS,
  WALLET_LEDGER_REASONS,
  WALLET_LOT_SOURCES,
  type ConsumableKind,
  type WalletLedgerReason,
  type WalletLotSource,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const SKU_CODE = /^[a-z0-9][a-z0-9._-]{1,63}$/u;

/* ------------------------------------------------------------ requests */

export class WalletPurchaseDto {
  @ApiProperty({ description: 'The SKU code, as `GET /me/wallet/skus` lists it.' })
  @IsString()
  @Matches(SKU_CODE)
  sku!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'A saved method’s id from `/me/billing/methods`, charged at once. Omitted, the answer carries a client secret for Stripe Elements to confirm.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;
}

export class StoreProductsDto {
  @ApiPropertyOptional({ description: 'The App Store product id (P78 maps receipts to it).' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  apple?: string;

  @ApiPropertyOptional({ description: 'The Play Store product id (P78).' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  google?: string;
}

/** TASK-092g · a Spotlight pack's own boost terms (`ConsumableBoostSchema`). */
export class ConsumableBoostDto {
  @ApiProperty({
    minimum: 1,
    maximum: 10_080,
    description: 'How long one credit boosts, in minutes.',
  })
  @IsInt()
  @Min(1)
  @Max(10_080)
  minutes!: number;

  @ApiProperty({
    minimum: 1,
    exclusiveMinimum: true,
    maximum: 100,
    description: 'The ranking multiplier, as (1 + score) × multiplier. More than 1.',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Max(100)
  multiplier!: number;
}

export class CreateConsumableSkuDto {
  @ApiProperty({ example: 'superswipe-5' })
  @IsString()
  @Matches(SKU_CODE)
  code!: string;

  @ApiProperty({ enum: CONSUMABLE_KINDS })
  @IsIn(CONSUMABLE_KINDS)
  kind!: ConsumableKind;

  @ApiProperty({ minimum: 1, maximum: 10_000, description: 'Credits one purchase adds.' })
  @IsInt()
  @Min(1)
  @Max(10_000)
  quantity!: number;

  @ApiProperty({
    nullable: true,
    minimum: 1,
    maximum: 3650,
    description: 'Days after purchase the credits expire; `null` never.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(3650)
  expiryDays!: number | null;

  @ApiPropertyOptional({ type: StoreProductsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StoreProductsDto)
  storeProducts?: StoreProductsDto;

  @ApiPropertyOptional({
    type: ConsumableBoostDto,
    nullable: true,
    description:
      'TASK-092g · a Spotlight pack only: its own duration and multiplier. Omitted or null: the region’s. Never editable.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ConsumableBoostDto)
  boost?: ConsumableBoostDto | null;
}

export class UpdateConsumableSkuDto {
  @ApiPropertyOptional({ description: 'On sale or not.' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Expiry for purchases made from now on. Lots already bought keep theirs.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(3650)
  expiryDays?: number | null;

  @ApiPropertyOptional({ type: StoreProductsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StoreProductsDto)
  storeProducts?: StoreProductsDto;
}

export class ConsumablePriceDto {
  @ApiProperty({
    nullable: true,
    description: 'ISO-3166-1 alpha-2; `null` is the price everywhere a country row does not cover.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(/^[A-Z]{2}$/u)
  country!: string | null;

  @ApiProperty({ example: 'USD' })
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ minimum: 1, description: 'Minor units.' })
  @IsInt()
  @Min(1)
  amount!: number;
}

export class SetConsumablePricesDto {
  @ApiProperty({ type: [ConsumablePriceDto] })
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => ConsumablePriceDto)
  prices!: ConsumablePriceDto[];
}

export class ConsumableSkuIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class UserIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;
}

/* ------------------------------------------------------------ responses */

export class ConsumableSkuResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: CONSUMABLE_KINDS }) kind!: ConsumableKind;
  @ApiProperty() quantity!: number;
  @ApiProperty({ nullable: true }) expiryDays!: number | null;
  @ApiProperty({ type: ConsumableBoostDto, nullable: true }) boost!: ConsumableBoostDto | null;
  @ApiProperty() active!: boolean;
  @ApiProperty({ type: StoreProductsDto }) storeProducts!: StoreProductsDto;
  @ApiProperty({ type: [ConsumablePriceDto] }) prices!: ConsumablePriceDto[];
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class ConsumableSkuListResponse {
  @ApiProperty({ type: [ConsumableSkuResponse] }) items!: ConsumableSkuResponse[];
}

export class PricedConsumableSkuResponse {
  @ApiProperty() code!: string;
  @ApiProperty({ enum: CONSUMABLE_KINDS }) kind!: ConsumableKind;
  @ApiProperty() quantity!: number;
  @ApiProperty({ nullable: true }) expiryDays!: number | null;
  @ApiProperty({ type: ConsumableBoostDto, nullable: true }) boost!: ConsumableBoostDto | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Minor units.' }) amount!: number;
}

export class PricedConsumableSkuListResponse {
  @ApiProperty({ type: [PricedConsumableSkuResponse] }) items!: PricedConsumableSkuResponse[];
}

export class WalletPurchaseResponse {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: ['pending', 'requires_action', 'succeeded', 'failed', 'cancelled'] })
  status!: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'cancelled';
  @ApiProperty({ nullable: true, description: 'For Stripe Elements; never logged.' })
  clientSecret!: string | null;
  @ApiProperty({ type: PricedConsumableSkuResponse }) sku!: PricedConsumableSkuResponse;
}

export class WalletAllowanceResponse {
  @ApiProperty() granted!: boolean;
  @ApiProperty() unlimited!: boolean;
  @ApiProperty({ nullable: true }) limit!: number | null;
  @ApiProperty({ nullable: true }) resetsAt!: string | null;
}

export class WalletLotResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: WALLET_LOT_SOURCES }) source!: WalletLotSource;
  @ApiProperty() quantity!: number;
  @ApiProperty() remaining!: number;
  @ApiProperty({ nullable: true }) expiresAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class WalletKindResponse {
  @ApiProperty({ enum: CONSUMABLE_KINDS }) kind!: ConsumableKind;
  @ApiProperty({ description: 'Credits spendable now.' }) available!: number;
  @ApiProperty({ type: WalletAllowanceResponse }) allowance!: WalletAllowanceResponse;
  @ApiProperty({ type: [WalletLotResponse], description: 'Live lots, in spending order.' })
  lots!: WalletLotResponse[];
}

export class WalletLedgerEntryResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: CONSUMABLE_KINDS }) kind!: ConsumableKind;
  @ApiProperty({ enum: WALLET_LEDGER_REASONS }) reason!: WalletLedgerReason;
  @ApiProperty() delta!: number;
  @ApiProperty() balanceAfter!: number;
  @ApiProperty({ nullable: true }) reference!: string | null;
  @ApiProperty() createdAt!: string;
}

export class WalletResponse {
  @ApiProperty({ type: [WalletKindResponse] }) kinds!: WalletKindResponse[];
  @ApiProperty({ type: [WalletLedgerEntryResponse], description: 'Newest first.' })
  ledger!: WalletLedgerEntryResponse[];
}
