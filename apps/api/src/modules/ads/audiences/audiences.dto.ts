/**
 * The wire of audiences and creative variants (P101g · `ADS-3`; ADR-145).
 * class-validator checks the outer shape (the global `ValidationPipe`'s
 * whitelist); the contracts schemas (`AdAudienceWriteSchema`,
 * `AdCreativeVariantWriteSchema`, `AdCreativeDecisionSchema`) then judge
 * every field, rules included, through `parseOrRefuse`.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AD_AUDIENCE_NAME_MAX,
  AD_AUDIENCE_RULE_KINDS,
  AD_CREATIVE_BODY_MAX,
  AD_CREATIVE_HEADLINE_MAX,
  AD_CREATIVE_VARIANT_KINDS,
  AD_CREATIVE_VARIANT_STATUSES,
  AD_CTA_KEYS,
  type AdCreativeVariantKind,
  type AdCreativeVariantStatus,
  type AdCta,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  OrganizationAdsParamDto,
  OrganizationCampaignParamsDto,
} from '../enterprise/enterprise-ads.dto.js';

const RULES_DESCRIPTION =
  'One rule of each kind at most, ANDed: `retargeting` (`event`: seen|clicked, `withinDays`), ' +
  '`followers` (`locationIds`), `reviewers`, `diners` and `service_customers` (`withinDays`, ' +
  '`locationIds`; empty is every location). Validated by `AdAudienceRulesSchema`.';

export class OrganizationAudienceParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  audienceId!: string;
}

export class AdAudienceWriteDto {
  @ApiProperty({ maxLength: AD_AUDIENCE_NAME_MAX })
  @IsString()
  @MaxLength(AD_AUDIENCE_NAME_MAX)
  name!: string;

  @ApiProperty({ type: 'array', items: { type: 'object' }, description: RULES_DESCRIPTION })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AD_AUDIENCE_RULE_KINDS.length)
  @IsObject({ each: true })
  rules!: Record<string, unknown>[];
}

export class OrganizationVariantParamsDto extends OrganizationCampaignParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;
}

export class BusinessVariantParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;
}

export class BusinessCoBrandingParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class AdCreativeVariantWriteDto {
  @ApiProperty({ enum: AD_CREATIVE_VARIANT_KINDS })
  @IsIn(AD_CREATIVE_VARIANT_KINDS)
  kind!: AdCreativeVariantKind;

  @ApiProperty({
    maxLength: AD_CREATIVE_HEADLINE_MAX,
    description: 'A `dynamic` variant names `{{location.name}}` or `{{location.city}}`.',
  })
  @IsString()
  @MaxLength(AD_CREATIVE_HEADLINE_MAX)
  headline!: string;

  @ApiPropertyOptional({ maxLength: AD_CREATIVE_BODY_MAX, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(AD_CREATIVE_BODY_MAX)
  body?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  imageMediaId?: string | null;

  @ApiProperty({ enum: AD_CTA_KEYS })
  @IsIn(AD_CTA_KEYS)
  cta!: AdCta;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'A `co_branded` variant’s partner listing; no other kind names one.',
  })
  @IsOptional()
  @IsUUID()
  partnerBusinessId?: string | null;
}

export class AdCreativeDecisionDto {
  @ApiProperty({ enum: ['approve', 'reject', 'retire'] })
  @IsIn(['approve', 'reject', 'retire'])
  decision!: 'approve' | 'reject' | 'retire';

  @ApiPropertyOptional({
    maxLength: 500,
    nullable: true,
    description: 'Required to reject or retire.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class AdminAudienceQueryDto {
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

export class AdminCreativeQueryDto extends AdminAudienceQueryDto {
  @ApiPropertyOptional({ enum: AD_CREATIVE_VARIANT_STATUSES })
  @IsOptional()
  @IsIn(AD_CREATIVE_VARIANT_STATUSES)
  status?: AdCreativeVariantStatus;
}

export class AdminCreativeParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;
}

export class AdminAudienceParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  audienceId!: string;
}
