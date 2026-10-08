/**
 * DTOs for the brand routes (TASK-107a · `MON-4`). `class-validator` shapes
 * each request for the global pipe and OpenAPI; the rules that need more (the
 * slug's shape, a hostname's normal form, a theme value against its key's
 * schema, a catalogued flag) are the contracts schemas' and the config
 * catalogue's, applied by the controllers and services, so a console and the
 * API cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  IsArray,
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
  BRAND_ACTIONS,
  BRAND_OPERATOR_SETTINGS,
  BRAND_PAYOUT_STATUSES,
  BRAND_STATES,
  type BrandAction,
  type BrandPayoutStatus,
  type BrandState,
} from '@jeiger/contracts';

import { BRANDS_MAX_PAGE } from './brands.constants.js';

const COUNTRY = /^[A-Z]{2}$/u;

/* ------------------------------------------------------------------ params */

export class BrandIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  brandId!: string;
}

export class BrandDomainParamDto extends BrandIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  domainId!: string;
}

export class BrandSettingParamDto extends BrandIdParamDto {
  @ApiProperty({ enum: BRAND_OPERATOR_SETTINGS })
  @IsString()
  @MaxLength(120)
  key!: string;
}

/** TASK-107i · `/admin/brand-payouts/:payoutId`. */
export class BrandPayoutParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  payoutId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class BusinessBrandParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  brandId!: string;
}

export class BusinessBrandDomainParamDto extends BusinessBrandParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  domainId!: string;
}

export class BusinessBrandSettingParamDto extends BusinessBrandParamDto {
  @ApiProperty({ enum: BRAND_OPERATOR_SETTINGS })
  @IsString()
  @MaxLength(120)
  key!: string;
}

/* ------------------------------------------------------------------ queries */

/** TASK-107b · the operator's revenue window; `BrandRevenueQuerySchema` has the rules. */
export class BrandRevenueQueryDto {
  @ApiProperty({ description: 'Inclusive lower bound, ISO-8601 with an offset.' })
  @IsString()
  from!: string;

  @ApiProperty({
    description: 'Exclusive upper bound, ISO-8601 with an offset; at most 366 days on.',
  })
  @IsString()
  to!: string;
}

export class PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: BRANDS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(BRANDS_MAX_PAGE)
  limit?: number;
}

export class BrandListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: BRAND_STATES })
  @IsOptional()
  @IsIn(BRAND_STATES)
  state?: BrandState;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only this partner’s brands.' })
  @IsOptional()
  @IsUUID()
  operatorPartnerId?: string;
}

/** TASK-107i · `GET /admin/brand-payouts`. */
export class BrandPayoutListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Only this brand’s payouts.' })
  @IsOptional()
  @IsUUID()
  brandId?: string;

  @ApiPropertyOptional({ enum: BRAND_PAYOUT_STATUSES })
  @IsOptional()
  @IsIn(BRAND_PAYOUT_STATUSES)
  status?: BrandPayoutStatus;
}

/* ------------------------------------------------------------------- bodies */

export class CreateBrandDto {
  @ApiProperty({ example: 'acme-dating', description: 'The `brand:<slug>` scope; never changes.' })
  @IsString()
  @MaxLength(64)
  slug!: string;

  @ApiProperty({ example: 'Acme Dating' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ format: 'uuid', description: 'A `brand`-kind partner.' })
  @IsUUID()
  operatorPartnerId!: string;

  @ApiProperty({ example: 'GB' })
  @IsString()
  @Matches(COUNTRY)
  defaultCountry!: string;
}

export class UpdateBrandDto {
  @ApiProperty({ example: 'Acme Dating' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'GB' })
  @IsString()
  @Matches(COUNTRY)
  defaultCountry!: string;
}

export class BrandTransitionDto {
  @ApiProperty({ enum: BRAND_ACTIONS })
  @IsIn(BRAND_ACTIONS)
  action!: BrandAction;

  @ApiProperty({ nullable: true, type: String, description: 'Required to suspend or retire.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason!: string | null;
}

export class AddBrandDomainDto {
  @ApiProperty({ example: 'date.acme.com' })
  @IsString()
  @MaxLength(253)
  hostname!: string;
}

export class BrandSettingDto {
  /** `@Allow()`: any JSON the key's own schema accepts (the `/admin/config` reasoning). */
  @ApiProperty({
    description: 'The value, validated against the key’s own schema.',
    type: 'object',
    additionalProperties: true,
    example: 'Acme Dating',
  })
  @Allow()
  value!: unknown;
}

export class BrandFeatureSetDto {
  @ApiProperty({ type: [String], description: 'Catalogued flag keys switched off for the brand.' })
  @IsArray()
  @IsString({ each: true })
  disabled!: string[];
}
