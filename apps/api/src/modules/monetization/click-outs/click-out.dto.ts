/**
 * Request shapes for click-outs (TASK-339 · `MON-6`).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  OUTBOUND_CLICK_KINDS,
  OUTBOUND_CLICK_SURFACES,
  REFERRAL_LIST_MAX_LIMIT,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumberString, IsOptional, IsUUID, Length, Max, Min } from 'class-validator';

export class ClickOutDto {
  @ApiProperty({ enum: OUTBOUND_CLICK_KINDS })
  @IsIn(OUTBOUND_CLICK_KINDS)
  kind!: (typeof OUTBOUND_CLICK_KINDS)[number];

  @ApiProperty({ enum: OUTBOUND_CLICK_SURFACES })
  @IsIn(OUTBOUND_CLICK_SURFACES)
  surface!: (typeof OUTBOUND_CLICK_SURFACES)[number];

  @ApiProperty({ format: 'uuid', description: 'A random id for this link on this page view.' })
  @IsUUID('4')
  token!: string;
}

export class ClickOutSummaryQueryDto {
  @ApiPropertyOptional({ description: 'How many days back, 1–366. 30 when absent.' })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  @Length(1, 3)
  days?: string;
}

/** TASK-339 · `GET …/click-outs`: the newest rows. */
export class ClickOutListQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: REFERRAL_LIST_MAX_LIMIT,
    description: '50 when absent.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REFERRAL_LIST_MAX_LIMIT)
  limit?: number;
}

/** TASK-339 · `GET /admin/click-outs`: every listing's, or one's. */
export class AdminClickOutListQueryDto extends ClickOutListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Only this listing’s clicks.' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}
