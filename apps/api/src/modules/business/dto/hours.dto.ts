/**
 * Hours, closures and holiday templates at the boundary (`BIZ-1`, feature
 * map §7).
 *
 * `@IsObject()` on the schedule shapes and a zod parse in `HoursService`, for
 * the reason `business.dto.ts` states: `WeeklyHoursSchema` already expresses
 * the overnight rule, the `24:00` rule and the six-intervals-a-day rule, and
 * restating them as decorators would be the same rules in two files disagreeing
 * about the third one somebody adds later.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  CLOSURE_KINDS,
  CLOSURE_REQUEST_STATUSES,
  OPEN_STATES,
  TAXONOMY_STATUSES,
  type ClosureKind,
  type ClosureRequestStatus,
  type TaxonomyStatus,
} from '@jeiger/contracts';

/** `YYYY-MM-DD` — a calendar date in the business's own zone, never an instant. */
const CALENDAR_DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

export class SetWeeklyHoursDto {
  @ApiProperty({
    description:
      'Keyed by weekday, Sunday `"0"` to Saturday `"6"`; each an array of `{opens, closes}` on a ' +
      '24-hour clock. `closes <= opens` means overnight; `24:00` closes at midnight.',
    example: { '1': [{ opens: '09:00', closes: '17:00' }] },
  })
  @IsObject()
  hours!: unknown;
}

export class SetTimezoneDto {
  @ApiProperty({
    nullable: true,
    example: 'Europe/London',
    description: 'Null falls back to the listing’s location’s zone (P15).',
  })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  timezone!: string | null;
}

export class SpecialHoursDto {
  @ApiProperty({ example: '2026-12-25' })
  @Matches(CALENDAR_DATE, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @ApiProperty({ description: 'A closed date carries no intervals.' })
  @IsBoolean()
  closed!: boolean;

  @ApiProperty({ description: 'Up to six `{opens, closes}` pairs.' })
  @IsArray()
  @ArrayMaxSize(6)
  @IsObject({ each: true })
  intervals!: unknown[];

  @ApiPropertyOptional({ nullable: true, example: 'Christmas Day' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  label?: string | null;
}

export class SpecialHoursDateParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ example: '2026-12-25' })
  @Matches(CALENDAR_DATE, { message: 'date must be YYYY-MM-DD' })
  date!: string;
}

export class AdoptHolidayTemplateDto {
  @ApiProperty({ format: 'uuid', nullable: true, description: 'Null drops the template.' })
  @IsOptional()
  @IsUUID('4')
  templateId!: string | null;
}

export class RequestClosureDto {
  @ApiProperty({ enum: CLOSURE_KINDS })
  @IsIn(CLOSURE_KINDS)
  kind!: ClosureKind;

  @ApiProperty({ example: '2026-12-21' })
  @Matches(CALENDAR_DATE, { message: 'startsOn must be YYYY-MM-DD' })
  startsOn!: string;

  @ApiProperty({
    nullable: true,
    example: '2026-12-27',
    description: 'Inclusive, and null exactly when the closure is permanent.',
  })
  @IsOptional()
  @Matches(CALENDAR_DATE, { message: 'endsOn must be YYYY-MM-DD' })
  endsOn!: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 2_000)
  reason?: string | null;
}

/** `/businesses/:businessId/closures/:closureId/...` — both ids, both uuids. */
export class ClosureParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  businessId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  closureId!: string;
}

export class DecideClosureDto {
  @ApiProperty({
    enum: ['approved', 'rejected', 'reopened'],
    description: '`reopened` applies only to a closure that was already approved.',
  })
  @IsIn(['approved', 'rejected', 'reopened'])
  decision!: 'approved' | 'rejected' | 'reopened';
}

export class ClosureQueryDto {
  @ApiPropertyOptional({ enum: CLOSURE_REQUEST_STATUSES })
  @IsOptional()
  @IsIn(CLOSURE_REQUEST_STATUSES)
  status?: ClosureRequestStatus;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class HolidayTemplateParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  templateId!: string;
}

export class WriteHolidayTemplateDto {
  @ApiProperty({ example: 'uk-bank-holidays-2026' })
  @IsString()
  @Length(1, 120)
  @Matches(/^[a-z0-9][a-z0-9-]*$/u, { message: 'key must be lower-case and hyphenated' })
  key!: string;

  @ApiProperty({ example: 'UK bank holidays 2026' })
  @IsString()
  @Length(1, 200)
  name!: string;

  @ApiPropertyOptional({
    nullable: true,
    example: 'GB',
    description: 'Advisory: which market it was written for. Nothing stops another adopting it.',
  })
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string | null;

  @ApiPropertyOptional({ enum: TAXONOMY_STATUSES, default: 'active' })
  @IsOptional()
  @IsIn(TAXONOMY_STATUSES)
  status?: TaxonomyStatus;

  @ApiProperty({
    type: [SpecialHoursDto],
    description: 'The whole calendar. Replaced as a set — a template *is* its dates.',
  })
  @IsArray()
  @ArrayMaxSize(400)
  @IsObject({ each: true })
  dates!: unknown[];
}

/* --------------------------------------------------------------- responses */

export class ScheduleResponse {
  @ApiProperty({ description: 'The regular weekly hours.' }) weekly!: unknown;
  @ApiProperty({ type: [SpecialHoursDto] }) special!: unknown[];
  @ApiProperty({ description: 'Rows contributed by an adopted holiday template.' })
  holidays!: unknown[];
  @ApiProperty({ description: 'Approved closures only — a request changes nothing.' })
  closures!: unknown[];
  @ApiProperty({ nullable: true, example: 'Europe/London' }) timezone!: string | null;
  @ApiProperty({
    nullable: true,
    description: 'Null when no zone is known — which is not the same as closed.',
  })
  openState!: { state: (typeof OPEN_STATES)[number] } | null;
}

export class ClosureResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) businessId!: string;
  @ApiProperty({ enum: CLOSURE_KINDS }) kind!: string;
  @ApiProperty() startsOn!: string;
  @ApiProperty({ nullable: true }) endsOn!: string | null;
  @ApiProperty({ nullable: true }) reason!: string | null;
  @ApiProperty({ enum: CLOSURE_REQUEST_STATUSES }) status!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) requestedBy!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) decidedBy!: string | null;
  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    description:
      'When the business asked for this closure to be lifted (feature map §7). Null when ' +
      'nobody has. The closure stays `approved` — and the listing stays shut — until an ' +
      'operator decides `reopened`.',
  })
  reopenRequestedAt?: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) decidedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class HolidayTemplateResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() key!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) country!: string | null;
  @ApiProperty({ enum: TAXONOMY_STATUSES }) status!: string;
  @ApiPropertyOptional({ type: [SpecialHoursDto] }) dates?: unknown[];
}
