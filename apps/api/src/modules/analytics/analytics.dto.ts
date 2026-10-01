/**
 * The analytics routes' inputs (P89 · `ANA-1`).
 *
 * The ingestion body is also parsed with the contracts' `.strict()`
 * `AnalyticsBatchSchema` in the controller; the class here is what the global
 * `ValidationPipe` (whitelist, forbid) and OpenAPI see. Query parameters are
 * strings on the wire, so the one number (`limit`) carries `@Type`, the P86c
 * rule.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ADMIN_ANALYTICS_DASHBOARDS,
  ANALYTICS_BATCH_MAX,
  CLIENT_ANALYTICS_EVENT_TYPES,
  TRAFFIC_SOURCES,
  type AnalyticsDashboardName,
  type ClientAnalyticsEventType,
  type TrafficSource,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** A calendar day and nothing else; `IsISO8601` then refuses the 30th of February. */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/u;

export class ClientAnalyticsEventDto {
  @ApiProperty({ enum: CLIENT_ANALYTICS_EVENT_TYPES })
  @IsIn(CLIENT_ANALYTICS_EVENT_TYPES)
  type!: ClientAnalyticsEventType;

  @ApiProperty({ description: 'The business or product the interaction was about.' })
  @IsUUID()
  entityId!: string;

  @ApiPropertyOptional({ enum: TRAFFIC_SOURCES, description: 'Where the visitor came from.' })
  @IsOptional()
  @IsIn(TRAFFIC_SOURCES)
  source?: TrafficSource;
}

export class AnalyticsBatchDto {
  @ApiProperty({ type: [ClientAnalyticsEventDto], maxItems: ANALYTICS_BATCH_MAX })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ANALYTICS_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => ClientAnalyticsEventDto)
  events!: ClientAnalyticsEventDto[];
}

export class AnalyticsRangeQueryDto {
  @ApiPropertyOptional({
    description: 'First UTC day, `YYYY-MM-DD`. Defaults to 30 days before `to`.',
  })
  @IsOptional()
  @Matches(ISO_DAY)
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'Last UTC day, `YYYY-MM-DD`. Defaults to yesterday.' })
  @IsOptional()
  @Matches(ISO_DAY)
  @IsISO8601({ strict: true })
  to?: string;
}

/** `?subjectId=` narrows §40's Business or Organizer dashboard to one business or group. */
export class AdminAnalyticsQueryDto extends AnalyticsRangeQueryDto {
  @ApiPropertyOptional({
    description: 'A business (`admin-business`) or group (`admin-organizer`); ignored elsewhere.',
  })
  @IsOptional()
  @IsUUID()
  subjectId?: string;
}

export class AdminAnalyticsParamDto {
  @ApiProperty({ enum: ADMIN_ANALYTICS_DASHBOARDS })
  @IsIn(ADMIN_ANALYTICS_DASHBOARDS)
  dashboard!: AnalyticsDashboardName;
}

export class AnalyticsTopQueryDto extends AnalyticsRangeQueryDto {
  @ApiProperty({ description: 'A catalogued metric counted per subject, e.g. `product.likes`.' })
  @IsString()
  metric!: string;

  @ApiProperty({ enum: ['business', 'group', 'product'] })
  @IsIn(['business', 'group', 'product'])
  subjectType!: 'business' | 'group' | 'product';

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class BusinessAnalyticsParamDto {
  @ApiProperty()
  @IsUUID()
  businessId!: string;
}

export class GroupAnalyticsParamDto {
  @ApiProperty()
  @IsUUID()
  groupId!: string;
}

export class NetworkAnalyticsParamDto {
  @ApiProperty()
  @IsUUID()
  networkId!: string;
}

export class OrganizationAnalyticsParamDto {
  @ApiProperty()
  @IsUUID()
  organizationId!: string;
}
