/**
 * Request shapes for P97b's Guest Manager routes (`RST-2`): class-validator for
 * the global `ValidationPipe` and the OpenAPI document. Each body and query is
 * parsed again with its `@jeiger/contracts` schema in the service, which holds
 * the cross-field rules (consent, a calendar's span, the text window). Queries
 * reach the service as plain objects of the fields sent (P88a: a DTO carries an
 * own `undefined` for every optional field).
 */

import {
  AUTO_NO_SHOW_MAX_MINUTES,
  GUEST_NOTE_MAX,
  GUEST_TAGS_MAX,
  GUEST_TEXT_MAX,
  GUEST_TEXT_SUBJECTS,
  TO_GO_ACTIONS,
  TO_GO_STATUSES,
  type GuestTextSubject,
  type ToGoActionName,
  type ToGoStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsEmail,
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
  ValidateIf,
} from 'class-validator';

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const E164 = /^\+[1-9]\d{1,14}$/u;

/* -------------------------------------------------------------- guestbook */

export class GuestbookQueryDto {
  @ApiPropertyOptional({ maxLength: 80, description: 'Part of the name the guest gave.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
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

export class GuestProfileWriteDto {
  @ApiPropertyOptional({ type: [String], maxItems: GUEST_TAGS_MAX })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GUEST_TAGS_MAX)
  @IsString({ each: true })
  @MaxLength(24, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ nullable: true, maxLength: GUEST_NOTE_MAX })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(GUEST_NOTE_MAX)
  note?: string | null;
}

export class GuestEmailCaptureDto {
  @ApiProperty({ maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ enum: [true], description: 'The guest agreed to hear from the restaurant.' })
  @Equals(true)
  consent!: true;
}

export class SeatingNoteDto {
  @ApiProperty({ nullable: true, maxLength: GUEST_NOTE_MAX })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(GUEST_NOTE_MAX)
  note!: string | null;
}

/* --------------------------------------------------------------- settings */

export class GuestManagerSettingsDto {
  @ApiProperty({
    nullable: true,
    minimum: 0,
    maximum: AUTO_NO_SHOW_MAX_MINUTES,
    description:
      'Minutes after its start a confirmed booking nobody arrived for is marked a no-show; ' +
      'null is off. Never less than `reservation.no_show_grace_minutes`.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(AUTO_NO_SHOW_MAX_MINUTES)
  autoNoShowMinutes!: number | null;

  @ApiProperty({ example: 'none', description: 'One of `guest_manager.pos_providers`.' })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,39}$/u)
  posProvider!: string;
}

/* ---------------------------------------------------------------- reports */

export class BookCalendarQueryDto {
  @ApiProperty({ example: '2026-10-01', description: 'A local date in the listing’s zone.' })
  @Matches(CALENDAR_DATE)
  from!: string;

  @ApiProperty({ example: '2026-10-31' })
  @Matches(CALENDAR_DATE)
  to!: string;
}

export class DailyReportQueryDto {
  @ApiPropertyOptional({
    example: '2026-10-01',
    description: 'Default: today, in the listing’s zone.',
  })
  @IsOptional()
  @Matches(CALENDAR_DATE)
  date?: string;
}

/* ------------------------------------------------------------------ texts */

export class GuestTextThreadQueryDto {
  @ApiProperty({ enum: GUEST_TEXT_SUBJECTS })
  @IsIn(GUEST_TEXT_SUBJECTS)
  subjectType!: GuestTextSubject;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  subjectId!: string;
}

export class GuestTextWriteDto extends GuestTextThreadQueryDto {
  @ApiProperty({ maxLength: GUEST_TEXT_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(GUEST_TEXT_MAX)
  body!: string;
}

/* ------------------------------------------------------------------ to-go */

export class ToGoOrderWriteDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  guestName!: string;

  @ApiPropertyOptional({ nullable: true, description: 'E.164. Where "ready" is texted.' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(E164)
  phone?: string | null;

  @ApiProperty({ maxLength: 500, description: 'What was ordered, as typed. No prices.' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  items!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  pickupAt!: string;
}

export class ToGoListQueryDto {
  @ApiPropertyOptional({ example: '2026-10-01', description: 'Pickup date; default today.' })
  @IsOptional()
  @Matches(CALENDAR_DATE)
  date?: string;

  @ApiPropertyOptional({ enum: TO_GO_STATUSES })
  @IsOptional()
  @IsIn(TO_GO_STATUSES)
  status?: ToGoStatus;
}

export class ToGoActionDto {
  @ApiProperty({ enum: TO_GO_ACTIONS })
  @IsIn(TO_GO_ACTIONS)
  action!: ToGoActionName;
}

/** Only the fields that were sent — what a `.strict()` query schema accepts. */
export function sent<T extends object>(dto: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(dto).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}
