/**
 * What `/admin/waitlists` and `/admin/attendance` take and answer (P86a,
 * feature map §40, `RSVP-2`, `RSVP-3`).
 *
 * The `AdminRsvpQueryDto` arrangement, including its `@Transform`: a repeated
 * query parameter arrives as a **string** when there is one of it, so an array
 * field needs the wrapper or a single `?status=waiting` is refused as a scalar
 * where an array was expected (the P55 finding).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  ATTENDANCE_STATUSES,
  CHECK_IN_METHODS,
  EVENT_WAITLIST_STATUSES,
  type AttendanceStatus,
  type CheckInMethod,
  type EventWaitlistStatus,
} from '@jeiger/contracts';

import type { RsvpRow, WaitlistEntryRow } from '../entities/rsvp.entity.js';

/** The `?status=` wrapper both queries share. */
const asArray = ({ value }: { value: unknown }): unknown =>
  value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value];

class AdminPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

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

export class AdminWaitlistQueryDto extends AdminPageQueryDto {
  @ApiPropertyOptional({ enum: EVENT_WAITLIST_STATUSES, isArray: true })
  @IsOptional()
  @Transform(asArray)
  @IsArray()
  @IsIn(EVENT_WAITLIST_STATUSES, { each: true })
  status?: EventWaitlistStatus[];
}

export class AdminAttendanceQueryDto extends AdminPageQueryDto {
  @ApiPropertyOptional({
    enum: ATTENDANCE_STATUSES,
    isArray: true,
    description: '§40’s *QR Check-ins* is `checked_in`; *No-shows* is `no_show`. Both when unset.',
  })
  @IsOptional()
  @Transform(asArray)
  @IsArray()
  @IsIn(ATTENDANCE_STATUSES, { each: true })
  status?: AttendanceStatus[];
}

export class AdminWaitlistResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({ enum: EVENT_WAITLIST_STATUSES }) status!: EventWaitlistStatus;
  @ApiProperty() guests!: number;
  @ApiProperty({ description: 'Whether the queue’s weighting applied to them.' })
  priority!: boolean;
  @ApiProperty({ type: Number, nullable: true, description: 'What an organizer decided.' })
  positionOverride!: number | null;
  @ApiProperty({ format: 'date-time' }) joinedAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) offeredAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  claimExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) resolvedAt!: string | null;
}

export class AdminWaitlistListResponse {
  @ApiProperty({ type: [AdminWaitlistResponse] }) items!: AdminWaitlistResponse[];
  @ApiProperty() total!: number;
}

export class AdminAttendanceResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true, type: String }) displayName!: string | null;
  @ApiProperty({ enum: ATTENDANCE_STATUSES }) attendance!: AttendanceStatus;
  @ApiProperty({ format: 'date-time' }) attendanceAt!: string;
  @ApiProperty({ enum: CHECK_IN_METHODS, nullable: true }) method!: CheckInMethod | null;
}

export class AdminAttendanceListResponse {
  @ApiProperty({ type: [AdminAttendanceResponse] }) items!: AdminAttendanceResponse[];
  @ApiProperty() total!: number;
}

export function toAdminWaitlistResponse(
  row: WaitlistEntryRow,
  displayName: string | null,
): AdminWaitlistResponse {
  return {
    id: row.id,
    eventId: row.eventId,
    userId: row.userId,
    displayName,
    status: row.status,
    guests: row.guests,
    priority: row.priority,
    positionOverride: row.positionOverride,
    joinedAt: row.joinedAt.toISOString(),
    offeredAt: row.offeredAt?.toISOString() ?? null,
    claimExpiresAt: row.claimExpiresAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}

/**
 * `null` for a row the query should never have returned.
 *
 * The filter is `attendance IN (…)`, so both columns are always set by the
 * database's own `rsvps_attendance_recorded_check` — but the entity's types say
 * `| null`, and a mapper that asserted otherwise would be the one place a
 * widened filter turned into a wrong row on a console.
 */
export function toAdminAttendanceResponse(
  row: RsvpRow,
  displayName: string | null,
): AdminAttendanceResponse | null {
  if (row.attendance === null || row.attendanceAt === null) return null;
  return {
    eventId: row.eventId,
    userId: row.userId,
    displayName,
    attendance: row.attendance,
    attendanceAt: row.attendanceAt.toISOString(),
    method: row.attendanceMethod,
  };
}
