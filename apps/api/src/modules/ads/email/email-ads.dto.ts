/**
 * The email advertising routes' DTOs (P106e · ADR-166). Validated twice, the
 * module's convention: `class-validator` here, then the contracts' `.strict()`
 * schema in the controller, which holds the cross-field rules (a span of at
 * most 90 days, ending on or after it starts).
 */

import {
  EMAIL_AD_BOOKING_STATUSES,
  EMAIL_AD_MAX_SENDS,
  EMAIL_AD_MIN_SENDS,
  EMAIL_AD_NOTE_MAX,
  EMAIL_AD_POSITIONS,
  EMAIL_AD_SLOT_NAME_MAX,
  EMAIL_AD_SLOT_STATUSES,
  EMAIL_AD_TEMPLATES,
  type EmailAdBookingStatus,
  type EmailAdPosition,
  type EmailAdSlotStatus,
  type EmailAdTemplate,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export class EmailAdSlotWriteDto {
  @ApiProperty({ enum: EMAIL_AD_TEMPLATES })
  @IsIn(EMAIL_AD_TEMPLATES)
  templateKey!: EmailAdTemplate;

  @ApiProperty({ enum: EMAIL_AD_POSITIONS })
  @IsIn(EMAIL_AD_POSITIONS)
  position!: EmailAdPosition;

  @ApiProperty({ maxLength: EMAIL_AD_SLOT_NAME_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(EMAIL_AD_SLOT_NAME_MAX)
  name!: string;
}

export class EmailAdSlotPatchDto {
  @ApiPropertyOptional({ maxLength: EMAIL_AD_SLOT_NAME_MAX })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(EMAIL_AD_SLOT_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ enum: EMAIL_AD_SLOT_STATUSES })
  @IsOptional()
  @IsIn(EMAIL_AD_SLOT_STATUSES)
  status?: EmailAdSlotStatus;
}

export class EmailAdBookingRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  slotId!: string;

  @ApiProperty({ format: 'uuid', description: 'One of the business’s auction campaigns.' })
  @IsUUID()
  campaignId!: string;

  @ApiProperty({ example: '2026-10-12', description: 'UTC day, today or later.' })
  @IsISO8601({ strict: true })
  @Matches(LOCAL_DATE)
  startsOn!: string;

  @ApiProperty({
    example: '2026-10-25',
    description: 'UTC day, included; at most 90 days after the start.',
  })
  @IsISO8601({ strict: true })
  @Matches(LOCAL_DATE)
  endsOn!: string;

  @ApiProperty({ minimum: EMAIL_AD_MIN_SENDS, maximum: EMAIL_AD_MAX_SENDS })
  @IsInt()
  @Min(EMAIL_AD_MIN_SENDS)
  @Max(EMAIL_AD_MAX_SENDS)
  maxSends!: number;
}

export class EmailAdDecisionDto {
  @ApiPropertyOptional({ maxLength: EMAIL_AD_NOTE_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(EMAIL_AD_NOTE_MAX)
  note?: string;
}

export class EmailAdRejectionDto {
  @ApiProperty({ maxLength: EMAIL_AD_NOTE_MAX, description: 'Why — the business reads it.' })
  @IsString()
  @MinLength(1)
  @MaxLength(EMAIL_AD_NOTE_MAX)
  note!: string;
}

export class EmailAdBookingListQueryDto {
  @ApiPropertyOptional({ enum: EMAIL_AD_BOOKING_STATUSES })
  @IsOptional()
  @IsIn(EMAIL_AD_BOOKING_STATUSES)
  status?: EmailAdBookingStatus;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class EmailAdReportQueryDto {
  @ApiProperty({ example: '2026-10-01' })
  @IsISO8601({ strict: true })
  @Matches(LOCAL_DATE)
  from!: string;

  @ApiProperty({ example: '2026-10-31' })
  @IsISO8601({ strict: true })
  @Matches(LOCAL_DATE)
  to!: string;
}

export class EmailAdClickDto {
  @ApiProperty({ format: 'uuid', description: 'The `eac` parameter of the unit’s link.' })
  @IsUUID()
  token!: string;
}
