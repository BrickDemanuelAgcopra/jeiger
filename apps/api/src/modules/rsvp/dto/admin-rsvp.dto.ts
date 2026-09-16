/**
 * What `/admin/rsvps` takes and answers (P55 · TASK-055, feature map §40,
 * `RSVP-1`).
 *
 * The row is `RsvpViewSchema` — the attendee's own view of their answer — plus
 * the account and its display name. The attendee's view needs no identity
 * because the person reading it wrote it; a console list does.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { RSVP_STATUSES, type RsvpAnswer, type RsvpStatus } from '@jeiger/contracts';

import type { RsvpRow } from '../entities/rsvp.entity.js';

export class AdminRsvpQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  eventId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @ApiPropertyOptional({ enum: RSVP_STATUSES, isArray: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(RSVP_STATUSES, { each: true })
  status?: RsvpStatus[];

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

export class AdminRsvpResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Null when the account has no name.' })
  displayName!: string | null;
  @ApiProperty({ enum: RSVP_STATUSES }) status!: RsvpStatus;
  @ApiProperty() guests!: number;
  @ApiProperty({ type: 'array', items: { type: 'object' } }) answers!: RsvpAnswer[];
  @ApiProperty() respondedAt!: string;
}

export class AdminRsvpListResponse {
  @ApiProperty({ type: [AdminRsvpResponse] }) items!: AdminRsvpResponse[];
  @ApiProperty() total!: number;
}

export function toAdminRsvpResponse(row: RsvpRow, displayName: string | null): AdminRsvpResponse {
  return {
    id: row.id,
    eventId: row.eventId,
    userId: row.userId,
    displayName,
    status: row.status,
    guests: row.guests,
    answers: row.answers,
    respondedAt: row.respondedAt.toISOString(),
  };
}
