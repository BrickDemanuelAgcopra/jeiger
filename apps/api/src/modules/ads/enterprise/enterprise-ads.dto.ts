/**
 * The enterprise ads routes' DTOs (P101c · ADR-143). Each body is validated
 * twice, the module's convention: `class-validator` here (the global pipe's
 * `whitelist` + `forbidNonWhitelisted`), then the contracts' `.strict()` zod
 * schema in the controller (`parseOrRefuse`), which holds the cross-field
 * rules — a sellable line, whole-month terms, a subject this product may
 * promote.
 */

import {
  AD_CONTRACT_MAX_LINES,
  AD_CONTRACT_MAX_NET_DAYS,
  AD_CONTRACT_STATUSES,
  AD_CTA_KEYS,
  AD_ENTERPRISE_CAMPAIGN_PRODUCTS,
  AD_INVOICE_PERIODS,
  AD_OBJECTIVES,
  ENTERPRISE_AD_PRODUCTS,
  ENTERPRISE_PRICING_MODELS,
  type AdContractStatus,
  type AdCta,
  type AdEnterpriseCampaignProduct,
  type AdInvoicePeriod,
  type AdObjective,
  type EnterpriseAdProduct,
  type EnterprisePricing,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export class OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  organizationId!: string;
}

export class OrganizationContractParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  contractId!: string;
}

export class OrganizationCampaignParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  campaignId!: string;
}

export class OrganizationInvoiceParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  invoiceId!: string;
}

export class AdContractLineWriteDto {
  @ApiProperty({ enum: ENTERPRISE_AD_PRODUCTS })
  @IsIn(ENTERPRISE_AD_PRODUCTS)
  product!: EnterpriseAdProduct;

  @ApiProperty({ enum: ENTERPRISE_PRICING_MODELS })
  @IsIn(ENTERPRISE_PRICING_MODELS)
  pricing!: EnterprisePricing;

  @ApiProperty({ description: 'Minor units: per thousand impressions, per click, or per month.' })
  @IsInt()
  @Min(1)
  priceMinor!: number;

  @ApiPropertyOptional({
    nullable: true,
    description: 'The daily cap every campaign under the line shares. Metered lines only.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  dailyCapMinor?: number | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'The organization’s locations it covers. Empty: every active location.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  locationIds?: string[];
}

export class AdContractWriteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  organizationId!: string;

  @ApiProperty({ example: 'GBP' })
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency!: string;

  @ApiProperty({ example: 'Europe/London' })
  @IsString()
  @MaxLength(64)
  timezone!: string;

  @ApiProperty({ enum: AD_INVOICE_PERIODS })
  @IsIn(AD_INVOICE_PERIODS)
  invoicePeriod!: AdInvoicePeriod;

  @ApiProperty({ minimum: 0, maximum: AD_CONTRACT_MAX_NET_DAYS })
  @IsInt()
  @Min(0)
  @Max(AD_CONTRACT_MAX_NET_DAYS)
  netDays!: number;

  @ApiProperty({ format: 'date', description: 'The first of a month.' })
  @Matches(LOCAL_DATE)
  startsOn!: string;

  @ApiPropertyOptional({ format: 'date', nullable: true, description: 'The last day of a month.' })
  @IsOptional()
  @Matches(LOCAL_DATE)
  endsOn?: string | null;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({ type: [AdContractLineWriteDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AD_CONTRACT_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => AdContractLineWriteDto)
  lines!: AdContractLineWriteDto[];
}

export class AdContractEndDto {
  @ApiProperty({ maxLength: 500, description: 'Why — kept on the contract and in the audit.' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  note!: string;
}

export class AdminContractListQueryDto {
  @ApiPropertyOptional({ enum: AD_CONTRACT_STATUSES })
  @IsOptional()
  @IsIn(AD_CONTRACT_STATUSES)
  status?: AdContractStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class EnterpriseSubjectDto {
  @ApiProperty({ enum: ['organization', 'business', 'product'] })
  @IsIn(['organization', 'business', 'product'])
  type!: 'organization' | 'business' | 'product';

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

export class EnterpriseCreativeDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  headline!: string;

  @ApiPropertyOptional({ maxLength: 140, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(140)
  body?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  imageMediaId?: string | null;

  @ApiProperty({ enum: AD_CTA_KEYS })
  @IsIn(AD_CTA_KEYS)
  cta!: AdCta;
}

export class EnterpriseCampaignWriteDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: AD_ENTERPRISE_CAMPAIGN_PRODUCTS })
  @IsIn(AD_ENTERPRISE_CAMPAIGN_PRODUCTS)
  product!: AdEnterpriseCampaignProduct;

  @ApiProperty({ enum: AD_OBJECTIVES })
  @IsIn(AD_OBJECTIVES)
  objective!: AdObjective;

  @ApiProperty({ type: EnterpriseSubjectDto })
  @ValidateNested()
  @Type(() => EnterpriseSubjectDto)
  subject!: EnterpriseSubjectDto;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  startsAt?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'P101g · one of the organization’s audiences; absent or null is everybody.',
  })
  @IsOptional()
  @IsUUID()
  audienceId?: string | null;

  @ApiProperty({ type: EnterpriseCreativeDto })
  @ValidateNested()
  @Type(() => EnterpriseCreativeDto)
  creative!: EnterpriseCreativeDto;
}

/**
 * TASK-335 · `PUT …/campaigns/:id/location-budgets`. The list is judged by the
 * contracts schema in the controller (`asSubmitted`, then strict); the pipe
 * checks only that it is a list of objects.
 */
export class CampaignLocationBudgetsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      '`[{ businessId, dailyBudgetMinor }]` — the whole list; a location left out has no budget of its own.',
  })
  @IsArray()
  @IsObject({ each: true })
  budgets!: Record<string, unknown>[];
}
