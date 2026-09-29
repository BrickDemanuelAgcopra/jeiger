/**
 * Request DTOs for menus and Menu Vision (P98a · `RST-3`).
 *
 * The global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`) holds the
 * shape at the boundary and feeds the OpenAPI document; the service parses the
 * **sent** fields again with the contracts' `.strict()` zod schemas, which
 * carry the rules a decorator cannot say (a list with no repeats, a draft's
 * item total) and are what `apps/business` validates with too.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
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
import {
  MENU_DRAFT_MAX_ITEMS,
  MENU_DRAFT_MAX_SECTIONS,
  MENU_ITEM_MAX_DIETARY,
  MENU_ITEM_MAX_PHOTOS,
} from '@jeiger/contracts';

const CURRENCY = /^[A-Z]{3}$/u;
const TAXONOMY_KEY = /^[a-z0-9][a-z0-9_]*$/u;
const MAX_PRICE_MINOR = 100_000_000;
const MAX_POSITION = 10_000;

export class MenuUpdateDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_POSITION, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_POSITION)
  position?: number;
}

export class MenuCreateDto extends MenuUpdateDto {
  @ApiProperty({ example: 'USD', description: 'Every price on the menu; never changes.' })
  @IsString()
  @Matches(CURRENCY)
  currency!: string;
}

export class MenuSectionWriteDto extends MenuUpdateDto {}

export class MenuItemWriteDto extends MenuUpdateDto {
  @ApiPropertyOptional({
    minimum: 0,
    maximum: MAX_PRICE_MINOR,
    nullable: true,
    description: 'Minor units of the menu’s currency; null for a dish printed without a price.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE_MINOR)
  priceMinor?: number | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MENU_ITEM_MAX_DIETARY,
    description: 'Keys of attributes catalogued in the taxonomy `dietary` group.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MENU_ITEM_MAX_DIETARY)
  @IsString({ each: true })
  @Matches(TAXONOMY_KEY, { each: true })
  dietary?: string[];

  @ApiPropertyOptional({ default: false, description: 'The restaurant’s own "popular dish" mark.' })
  @IsOptional()
  @IsBoolean()
  popular?: boolean;

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: MENU_ITEM_MAX_PHOTOS })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MENU_ITEM_MAX_PHOTOS)
  @IsUUID('all', { each: true })
  photoIds?: string[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  available?: boolean;
}

export class MenuImportCreateDto {
  @ApiProperty({ format: 'uuid', description: 'A photograph in this restaurant’s gallery.' })
  @IsUUID()
  mediaId!: string;

  @ApiProperty({ example: 'USD', description: 'The currency the photographed prices are in.' })
  @IsString()
  @Matches(CURRENCY)
  currency!: string;
}

export class MenuDraftItemDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_PRICE_MINOR, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_PRICE_MINOR)
  priceMinor?: number | null;

  @ApiPropertyOptional({ type: [String], maxItems: MENU_ITEM_MAX_DIETARY })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MENU_ITEM_MAX_DIETARY)
  @IsString({ each: true })
  @Matches(TAXONOMY_KEY, { each: true })
  dietary?: string[];
}

export class MenuDraftSectionDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiProperty({ type: [MenuDraftItemDto], maxItems: MENU_DRAFT_MAX_ITEMS })
  @IsArray()
  @ArrayMaxSize(MENU_DRAFT_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => MenuDraftItemDto)
  items!: MenuDraftItemDto[];
}

/** The reviewed draft, as `apps/business` sends it back. */
export class MenuDraftDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ maxLength: 1000, nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiProperty({ type: [MenuDraftSectionDto], minItems: 1, maxItems: MENU_DRAFT_MAX_SECTIONS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MENU_DRAFT_MAX_SECTIONS)
  @ValidateNested({ each: true })
  @Type(() => MenuDraftSectionDto)
  sections!: MenuDraftSectionDto[];
}

/**
 * Only the fields that were sent, recursively — what a `.strict()` schema
 * accepts. `class-transformer` gives a DTO an own `undefined` property for
 * every optional field it declares (the P88a finding), and a nested DTO
 * carries the same.
 */
export function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, plain(entry)]),
  );
}
