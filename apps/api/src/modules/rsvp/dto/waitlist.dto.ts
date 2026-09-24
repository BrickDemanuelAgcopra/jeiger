/**
 * The wire shapes of the waitlist and check-in routes (`RSVP-2`, `RSVP-3`;
 * P86a).
 *
 * The contracts are `EventWaitlistJoinSchema`, `EventWaitlistReorderSchema`,
 * `CheckInScanSchema`, `AttendanceWriteSchema` and the `*ViewSchema`s in
 * `@jeiger/contracts`; these are their class-validator and Swagger mirrors, the
 * `rsvp.dto.ts` arrangement — the DTO bounds the shape and the controller parses
 * the zod schema, which carries the cross-field rules.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ATTENDANCE_STATUSES,
  CHECK_IN_METHODS,
  EVENT_WAITLIST_STATUSES,
  RSVP_STATUSES,
  type AttendanceStatus,
  type CheckInMethod,
  type EventWaitlistStatus,
} from '@jeiger/contracts';

import { RsvpEventParamDto } from './rsvp.dto.js';

/* -------------------------------------------------------------- parameters */

export class WaitlistEntryParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'The queue entry.' })
  @IsUUID('4')
  entryId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class WaitlistJoinDto {
  @ApiPropertyOptional({ minimum: 0, default: 0, description: 'Plus-ones this entry would bring.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  guests?: number;
}

export class WaitlistReorderDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'Where to put them. Lower is earlier; `null` clears the override.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  position!: number | null;
}

export class CheckInScanDto {
  @ApiProperty({ description: 'The code off the attendee’s screen.' })
  @IsString()
  @MaxLength(200)
  token!: string;
}

export class AttendanceWriteDto {
  @ApiProperty({ type: [String], format: 'uuid', description: 'One account, or up to 500.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  userIds!: string[];

  @ApiProperty({
    enum: ATTENDANCE_STATUSES,
    nullable: true,
    description: '`null` clears a mistake and records an `undone` row in the history.',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_STATUSES)
  status!: AttendanceStatus | null;
}

export class AttendanceHistoryQueryDto {
  /*
   * `@Type(() => Number)` on both, which is `AdminPageQueryDto`'s arrangement
   * and is not optional here (P86c).
   *
   * A query parameter arrives as a **string**, and the global
   * `ValidationPipe`'s `transform` does not coerce one without being told the
   * target type. Without it `?limit=5` fails `@IsInt`, `@Min` and `@Max` —
   * five field errors across the two properties — so `GET /me/attendance`
   * answered 400 to every caller that passed a page size and 200 to one that
   * passed nothing at all. P86a's live walkthrough called it bare; `apps/web`'s
   * attendance history was the first caller to page it, and it error-boundaried
   * the whole screen.
   */
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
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

/* ---------------------------------------------------------------- responses */

export class WaitlistEntryResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: EVENT_WAITLIST_STATUSES }) status!: EventWaitlistStatus;
  @ApiProperty() guests!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'From 1 while in the queue.' })
  position!: number | null;
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) offeredAt!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'When the held place goes back to the queue.',
  })
  claimExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) resolvedAt!: string | null;
}

export class OrganizerWaitlistEntryResponse extends WaitlistEntryResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ description: 'Whether the queue’s weighting applied to them.' })
  priority!: boolean;
  @ApiProperty({ type: Number, nullable: true }) positionOverride!: number | null;
}

export class WaitlistLineResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ description: 'Whether this event is taking entries at all.' }) open!: boolean;
  @ApiProperty({ type: [OrganizerWaitlistEntryResponse] })
  entries!: OrganizerWaitlistEntryResponse[];
  @ApiProperty() waitingCount!: number;
  @ApiProperty() offeredCount!: number;
  @ApiProperty({ description: 'The weighting in force, so the console explains its order.' })
  priorityBonusMinutes!: number;
  @ApiProperty() claimWindowMinutes!: number;
}

export class AttendeeQrResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ description: 'Shown once. Every later ask replaces it.' }) token!: string;
  @ApiProperty({ format: 'date-time' }) issuedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) opensAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closesAt!: string | null;
}

export class AttendanceRowResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ enum: RSVP_STATUSES }) rsvpStatus!: string;
  @ApiProperty() guests!: number;
  @ApiProperty({
    enum: ATTENDANCE_STATUSES,
    nullable: true,
    description: '`null` is “nobody has said” — never rendered as a no-show.',
  })
  attendance!: AttendanceStatus | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) attendanceAt!: string | null;
  @ApiProperty({ enum: CHECK_IN_METHODS, nullable: true }) method!: CheckInMethod | null;
}

export class AttendanceListResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) opensAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closesAt!: string | null;
  @ApiProperty() scannerOpen!: boolean;
  @ApiProperty() checkedInCount!: number;
  @ApiProperty() noShowCount!: number;
  @ApiProperty({ description: 'Listed attendees nobody has said anything about yet.' })
  undecidedCount!: number;
  @ApiProperty({ type: [AttendanceRowResponse] }) rows!: AttendanceRowResponse[];
}

export class AttendanceHistoryRowResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: ATTENDANCE_STATUSES }) attendance!: AttendanceStatus;
  @ApiProperty({ format: 'date-time' }) attendanceAt!: string;
}

export class AttendanceHistoryResponse {
  @ApiProperty({ type: [AttendanceHistoryRowResponse] }) items!: AttendanceHistoryRowResponse[];
  @ApiProperty() total!: number;
}
