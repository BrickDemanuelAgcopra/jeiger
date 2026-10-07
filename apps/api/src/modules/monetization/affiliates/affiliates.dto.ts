/**
 * DTOs for the affiliate routes (TASK-106c · `MON-4`). `class-validator`
 * shapes each request for the global pipe and OpenAPI; the rules that need
 * more than one field (a contract ends after it starts, an `https:` site) are
 * the contracts schemas', applied by the controllers, so a console and the API
 * cannot disagree about them.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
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
  AFFILIATE_ATTRIBUTION_MODELS,
  AFFILIATE_CLICK_SURFACES,
  AFFILIATE_CONVERSION_STATES,
  AFFILIATE_COOKIE_WINDOW_MAX_DAYS,
  AFFILIATE_COOKIE_WINDOW_MIN_DAYS,
  AFFILIATE_PAYOUT_STATUSES,
  AFFILIATE_TARGET_KINDS,
  PARTNER_ACTIONS,
  PARTNER_CONTRACT_ACTIONS,
  PARTNER_KINDS,
  PARTNER_STATES,
  type AffiliateAttributionModel,
  type AffiliateClickSurface,
  type AffiliateConversionState,
  type AffiliatePayoutStatus,
  type AffiliateTargetKind,
  type PartnerAction,
  type PartnerContractAction,
  type PartnerKind,
  type PartnerState,
} from '@jeiger/contracts';

import { AFFILIATES_MAX_PAGE } from './affiliates.constants.js';

const COUNTRY = /^[A-Z]{2}$/u;

/* ------------------------------------------------------------------ params */

export class PartnerIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  partnerId!: string;
}

export class PartnerContractParamDto extends PartnerIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  contractId!: string;
}

export class PartnerLinkParamDto extends PartnerIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  linkId!: string;
}

export class ConversionIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  conversionId!: string;
}

export class PayoutIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  payoutId!: string;
}

export class ClickIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clickId!: string;
}

export class BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  businessId!: string;
}

export class BusinessLinkParamDto extends BusinessIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  linkId!: string;
}

/* ------------------------------------------------------------------ queries */

export class PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The last id of the previous page.' })
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: AFFILIATES_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AFFILIATES_MAX_PAGE)
  limit?: number;
}

export class PartnerListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: PARTNER_STATES })
  @IsOptional()
  @IsIn(PARTNER_STATES)
  state?: PartnerState;

  @ApiPropertyOptional({ enum: PARTNER_KINDS })
  @IsOptional()
  @IsIn(PARTNER_KINDS)
  kind?: PartnerKind;
}

export class ConversionListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ enum: AFFILIATE_CONVERSION_STATES })
  @IsOptional()
  @IsIn(AFFILIATE_CONVERSION_STATES)
  state?: AffiliateConversionState;
}

export class PayoutListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @ApiPropertyOptional({ enum: AFFILIATE_PAYOUT_STATUSES })
  @IsOptional()
  @IsIn(AFFILIATE_PAYOUT_STATUSES)
  status?: AffiliatePayoutStatus;
}

/* ------------------------------------------------------------------- bodies */

export class CreatePartnerDto {
  @ApiProperty({ enum: PARTNER_KINDS })
  @IsIn(PARTNER_KINDS)
  kind!: PartnerKind;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'US' })
  @Matches(COUNTRY)
  country!: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  businessId!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  @IsOptional()
  @IsUUID()
  userId!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'An `https:` URL.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website!: string | null;

  @ApiProperty({ nullable: true, type: String, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'TASK-106i · the ordering provider an `integration` partner is.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  orderingProvider?: string | null;
}

export class UpdatePartnerDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ nullable: true, type: String, description: 'An `https:` URL.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website!: string | null;

  @ApiProperty({ nullable: true, type: String, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'TASK-106i · the ordering provider an `integration` partner is.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  orderingProvider?: string | null;
}

export class PartnerTransitionDto {
  @ApiProperty({ enum: PARTNER_ACTIONS })
  @IsIn(PARTNER_ACTIONS)
  action!: PartnerAction;

  @ApiProperty({
    nullable: true,
    type: String,
    maxLength: 1000,
    description: 'Required to suspend or terminate.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason!: string | null;
}

export class CreatePartnerContractDto {
  @ApiProperty({ format: 'date-time' })
  @IsString()
  startsAt!: string;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  @IsOptional()
  @IsString()
  endsAt!: string | null;

  @ApiProperty({
    minimum: AFFILIATE_COOKIE_WINDOW_MIN_DAYS,
    maximum: AFFILIATE_COOKIE_WINDOW_MAX_DAYS,
    description: 'How long after a click a purchase can still earn.',
  })
  @IsInt()
  @Min(AFFILIATE_COOKIE_WINDOW_MIN_DAYS)
  @Max(AFFILIATE_COOKIE_WINDOW_MAX_DAYS)
  cookieWindowDays!: number;

  @ApiProperty({ enum: AFFILIATE_ATTRIBUTION_MODELS })
  @IsIn(AFFILIATE_ATTRIBUTION_MODELS)
  attributionModel!: AffiliateAttributionModel;

  @ApiProperty({ nullable: true, type: String, maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  terms!: string | null;
}

export class PartnerContractTransitionDto {
  @ApiProperty({ enum: PARTNER_CONTRACT_ACTIONS })
  @IsIn(PARTNER_CONTRACT_ACTIONS)
  action!: PartnerContractAction;
}

export class CreateAffiliateLinkDto {
  @ApiProperty({ enum: AFFILIATE_TARGET_KINDS })
  @IsIn(AFFILIATE_TARGET_KINDS)
  targetKind!: AffiliateTargetKind;

  @ApiProperty({ format: 'uuid', description: 'A product id, or a business id for a venue.' })
  @IsUUID()
  targetId!: string;

  @ApiProperty({ nullable: true, type: String, maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label!: string | null;
}

export class AffiliateApplicationDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'US', description: 'Where the partner is paid and taxed.' })
  @Matches(COUNTRY)
  country!: string;

  @ApiProperty({ nullable: true, type: String, description: 'An `https:` URL.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website!: string | null;
}

export class AffiliateClickDto {
  @ApiProperty({ description: 'The tracking code, as followed or typed.', maxLength: 40 })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  code!: string;

  @ApiProperty({ enum: AFFILIATE_CLICK_SURFACES })
  @IsIn(AFFILIATE_CLICK_SURFACES)
  surface!: AffiliateClickSurface;
}
