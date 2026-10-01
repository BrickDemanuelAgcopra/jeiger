/**
 * Offline attribution's DTOs (P101d · ADR-144): `class-validator` for the
 * global pipe's `whitelist` + `forbidNonWhitelisted`, the module's convention
 * (P101c). The Conversion API's body is read raw and parsed by its contracts
 * schema, because the signature is over the bytes.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

import { OrganizationAdsParamDto } from '../enterprise/enterprise-ads.dto.js';

export class OrganizationConversionKeyParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  keyId!: string;
}

export class OrganizationTrackingNumberParamsDto extends OrganizationAdsParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  numberId!: string;
}

export class TrackingNumberCreateDto {
  @ApiProperty({ format: 'uuid', description: 'The location whose phone calls are forwarded to.' })
  @IsUUID()
  businessId!: string;
}

export class AdminCampaignParamsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  campaignId!: string;
}

export class AdminTrackingNumbersQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}
