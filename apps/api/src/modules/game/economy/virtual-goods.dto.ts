/**
 * The virtual-goods routes' DTOs (P102a · `RPS-8`): `class-validator` at the
 * boundary, then the `@jeiger/contracts` schema in the controller, built from
 * the fields that were sent (`class-transformer` gives an absent optional an
 * own `undefined`, which a `.strict()` parse refuses — P88a).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { VIRTUAL_GOOD_KINDS, VIRTUAL_GOOD_RARITIES } from '@jeiger/contracts';

export class VirtualGoodPurchaseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  itemId!: string;
}

export class VirtualGoodGiftDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  itemId!: string;

  @ApiProperty({ format: 'uuid', description: 'Who receives the item. Coins never move.' })
  @IsUUID()
  recipientUserId!: string;
}

/** An absent slot is left alone; `null` unequips. */
export class VirtualGoodEquipDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  arena_theme?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  skin?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  animation?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  badge?: string | null;
}

export class CoinLedgerQueryDto {
  @ApiPropertyOptional({ description: 'A ledger id from the previous page’s `next`.' })
  @IsOptional()
  @Matches(/^[1-9][0-9]{0,18}$/u)
  before?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class VirtualGoodIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class AdminVirtualGoodUpdateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(280)
  description?: string;

  @ApiPropertyOptional({ enum: VIRTUAL_GOOD_RARITIES })
  @IsOptional()
  @IsIn(VIRTUAL_GOOD_RARITIES)
  rarity?: string;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 1 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  dropRate?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  priceCoins?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  defaultOwned?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({ description: 'Per-kind assets; checked by the compliance guard.' })
  @IsOptional()
  @IsObject()
  assets?: Record<string, unknown>;
}

export class AdminVirtualGoodCreateDto extends AdminVirtualGoodUpdateDto {
  @ApiProperty({ pattern: '^[a-z0-9_]{1,32}$' })
  @Matches(/^[a-z0-9_]{1,32}$/u)
  sku!: string;

  @ApiProperty({ enum: VIRTUAL_GOOD_KINDS })
  @IsIn(VIRTUAL_GOOD_KINDS)
  kind!: string;
}

/** The fields actually sent, for a `.strict()` contracts parse. */
export function sentFields<T extends object>(dto: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(dto).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}
