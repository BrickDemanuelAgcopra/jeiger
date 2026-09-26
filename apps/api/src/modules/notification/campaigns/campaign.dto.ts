/**
 * Platform campaigns' Nest boundary (P90d). A DTO here checks shape only; the
 * body is validated again, fully, against `MarketingCampaignRequestSchema` in
 * the service — the field messages a console shows come from there.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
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
} from 'class-validator';
import {
  MARKETING_AUDIENCE_KINDS,
  MARKETING_BODY_MAX,
  MARKETING_CAMPAIGN_CHANNELS,
  MARKETING_CAMPAIGN_STATUSES,
  MARKETING_TITLE_MAX,
  MAX_PAGE_SIZE,
  type MarketingCampaignChannel,
} from '@jeiger/contracts';

export class SendCampaignDto {
  @ApiProperty({ maxLength: MARKETING_TITLE_MAX })
  @IsString()
  @MaxLength(MARKETING_TITLE_MAX * 2)
  title!: string;

  @ApiProperty({ maxLength: MARKETING_BODY_MAX })
  @IsString()
  @MaxLength(MARKETING_BODY_MAX * 2)
  body!: string;

  @ApiProperty({ enum: MARKETING_CAMPAIGN_CHANNELS, isArray: true })
  @IsArray()
  @IsIn(MARKETING_CAMPAIGN_CHANNELS, { each: true })
  channels!: MarketingCampaignChannel[];

  @ApiProperty({
    description:
      '`{ "kind": "country", "country": "GB" }` or `{ "kind": "city", "locationId": "<uuid>" }`.',
  })
  @IsObject()
  audience!: Record<string, unknown>;
}

export class CampaignAudienceQueryDto {
  @ApiProperty({ enum: MARKETING_AUDIENCE_KINDS })
  @IsIn(MARKETING_AUDIENCE_KINDS)
  kind!: 'country' | 'city';

  @ApiPropertyOptional({ example: 'GB' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{2}$/u)
  country?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class CampaignListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class CampaignIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}

/* ----------------------------------------------------------------- responses */

export class MarketingPlaceResponse {
  @ApiProperty({ enum: MARKETING_AUDIENCE_KINDS }) kind!: string;
  @ApiProperty({ format: 'uuid' }) locationId!: string;
  @ApiProperty({ type: String, nullable: true }) country!: string | null;
  @ApiProperty() name!: string;
}

export class MarketingCampaignResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: MARKETING_CAMPAIGN_CHANNELS, isArray: true }) channels!: string[];
  @ApiProperty({ type: MarketingPlaceResponse }) place!: MarketingPlaceResponse;
  @ApiProperty({ enum: MARKETING_CAMPAIGN_STATUSES }) status!: string;
  @ApiProperty() consentingAtSend!: number;
  @ApiProperty() addressed!: number;
  @ApiProperty() pages!: number;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) sentBy!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) completedAt!: string | null;
}

export class MarketingCampaignListResponse {
  @ApiProperty({ type: [MarketingCampaignResponse] }) items!: MarketingCampaignResponse[];
  @ApiProperty() total!: number;
}

export class MarketingAudiencePreviewResponse {
  @ApiProperty({ type: MarketingPlaceResponse }) place!: MarketingPlaceResponse;
  @ApiProperty({ description: 'Accounts in the place that opted in to marketing. A count.' })
  consenting!: number;
}

class WindowLimitResponse {
  @ApiProperty() max!: number;
  @ApiProperty() windowHours!: number;
}

export class MarketingCampaignRulesResponse {
  @ApiProperty({ description: '`marketing_campaigns`: off means nothing new is sent.' })
  open!: boolean;
  @ApiProperty() titleMax!: number;
  @ApiProperty() bodyMax!: number;
  @ApiProperty({ enum: MARKETING_CAMPAIGN_CHANNELS, isArray: true }) channels!: string[];
  @ApiProperty({ type: WindowLimitResponse }) limit!: WindowLimitResponse;
}
