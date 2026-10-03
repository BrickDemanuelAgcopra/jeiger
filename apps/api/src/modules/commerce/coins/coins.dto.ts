/**
 * `/me/coins/packs`, `/me/coins/purchases` and `/admin/coin-packs` shapes
 * (P102b · `RPS-8`, `MON-1`). The contracts schemas in
 * `@jeiger/contracts/coin-packs` are the wire truth; these classes are what the
 * global `ValidationPipe` and Swagger read.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { BILLING_STORES, COIN_PACK_MAX_COINS, type BillingStore } from '@jeiger/contracts';

import { ConsumablePriceDto, StoreProductsDto } from '../wallet/wallet.dto.js';

const PACK_CODE = /^[a-z0-9][a-z0-9._-]{1,63}$/u;

/* ------------------------------------------------------------ requests */

export class CoinPurchaseDto {
  @ApiProperty({ description: 'The pack code, as `GET /me/coins/packs` lists it.' })
  @IsString()
  @Matches(PACK_CODE)
  pack!: string;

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

export class CreateCoinPackDto {
  @ApiProperty({ example: 'coins-500' })
  @IsString()
  @Matches(PACK_CODE)
  code!: string;

  @ApiProperty({
    minimum: 1,
    maximum: COIN_PACK_MAX_COINS,
    description: 'Coins one purchase adds. Never changes.',
  })
  @IsInt()
  @Min(1)
  @Max(COIN_PACK_MAX_COINS)
  coins!: number;

  @ApiPropertyOptional({ type: StoreProductsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StoreProductsDto)
  storeProducts?: StoreProductsDto;
}

export class UpdateCoinPackDto {
  @ApiPropertyOptional({ description: 'On sale or not.' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ type: StoreProductsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => StoreProductsDto)
  storeProducts?: StoreProductsDto;
}

export class CoinPackIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

/* ------------------------------------------------------------ responses */

export class CoinPackResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() coins!: number;
  @ApiProperty() active!: boolean;
  @ApiProperty({ type: StoreProductsDto }) storeProducts!: StoreProductsDto;
  @ApiProperty({ type: [ConsumablePriceDto] }) prices!: ConsumablePriceDto[];
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class CoinPackListResponse {
  @ApiProperty({ type: [CoinPackResponse] }) items!: CoinPackResponse[];
}

export class CoinPackSalesResponse {
  @ApiProperty({ format: 'uuid' }) packId!: string;
  @ApiProperty({ description: 'Every charge that bought the pack, credited or not.' })
  purchases!: number;
  @ApiProperty({ description: 'Charges whose coins reached a wallet.' }) credited!: number;
  @ApiProperty() coinsCredited!: number;
  @ApiProperty({ description: 'Taken back by a refund, a lost dispute or a store revocation.' })
  coinsRevoked!: number;
  @ApiProperty({ description: 'Owed back by a reversal but already spent (PRD §12 q1020).' })
  coinsUnrecovered!: number;
}

export class CoinPackSalesListResponse {
  @ApiProperty({ type: [CoinPackSalesResponse] }) items!: CoinPackSalesResponse[];
}

export class PricedCoinPackResponse {
  @ApiProperty() code!: string;
  @ApiProperty() coins!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'Minor units.' }) amount!: number;
}

export class PricedCoinPackListResponse {
  @ApiProperty({ type: [PricedCoinPackResponse] }) items!: PricedCoinPackResponse[];
}

export class CoinStorePackResponse {
  @ApiProperty() pack!: string;
  @ApiProperty() coins!: number;
  @ApiProperty({ description: 'The product id to buy at the store.' }) productId!: string;
}

export class CoinStorePackListResponse {
  @ApiProperty({ enum: BILLING_STORES }) store!: BillingStore;
  @ApiProperty({ type: [CoinStorePackResponse] }) items!: CoinStorePackResponse[];
}

export class CoinPurchaseResponse {
  @ApiProperty({ format: 'uuid' }) transactionId!: string;
  @ApiProperty({ enum: ['pending', 'requires_action', 'succeeded', 'failed', 'cancelled'] })
  status!: 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'cancelled';
  @ApiProperty({ nullable: true, description: 'For Stripe Elements; never logged.' })
  clientSecret!: string | null;
  @ApiProperty({ type: PricedCoinPackResponse }) pack!: PricedCoinPackResponse;
}
