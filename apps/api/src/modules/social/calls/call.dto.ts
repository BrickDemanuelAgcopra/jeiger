/**
 * The HTTP boundary of calls (TASK-104a · `SOC-3`). The wire shapes are
 * `@jeiger/contracts`'; these classes are what the global `ValidationPipe`
 * (whitelist, forbid non-whitelisted) checks and what Swagger draws.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  CALL_END_REASONS,
  CALL_MEDIA,
  CALL_STATUSES,
  type Call,
  type CallAvailability,
  type CallEndReason,
  type CallMedia,
  type CallPage,
  type CallSession,
  type CallStatus,
  type JitsiSession,
} from '@jeiger/contracts';

import { CALL_HISTORY_DEFAULT_LIMIT, CALL_HISTORY_MAX_LIMIT } from './call.service.js';

export class CallIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  callId!: string;
}

export class CallConversationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  conversationId!: string;
}

export class StartCallDto {
  @ApiProperty({ enum: CALL_MEDIA })
  @IsIn(CALL_MEDIA)
  media!: CallMedia;
}

export class EndCallDto {
  @ApiPropertyOptional({
    enum: ['hung_up', 'failed'],
    description:
      '`failed` when the connection never came up or dropped; only an answered call can fail.',
  })
  @IsOptional()
  @IsIn(['hung_up', 'failed'])
  reason?: 'hung_up' | 'failed';
}

export class ReportCallDto {
  @ApiProperty({ maxLength: 120, description: 'A `report_reasons` catalogue key.' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  reason!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/** `CallQualityBodySchema`'s bounds, restated for the pipe. */
export class CallQualityDto {
  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 60_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60_000)
  rttMs?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 60_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60_000)
  jitterMs?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  packetLossPct?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  bitrateKbps?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 120_000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120_000)
  setupMs?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsBoolean()
  relayed?: boolean | null;
}

export class CallHistoryQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: CALL_HISTORY_MAX_LIMIT,
    default: CALL_HISTORY_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CALL_HISTORY_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

/* --------------------------------------------------------------- responses */

/** Swagger-only: the wire shapes are `@jeiger/contracts`'. */
export class CallResponse implements Call {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) conversationId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) callerId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) calleeId!: string | null;
  @ApiProperty({ enum: CALL_MEDIA }) media!: CallMedia;
  @ApiProperty({ enum: CALL_STATUSES }) status!: CallStatus;
  @ApiProperty({ enum: CALL_END_REASONS, nullable: true }) endReason!: CallEndReason | null;
  @ApiProperty({ format: 'date-time' }) startedAt!: string;
  @ApiProperty({ format: 'date-time' }) ringExpiresAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) answeredAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) endsBy!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) endedAt!: string | null;
  @ApiProperty({ nullable: true, type: Number }) durationSeconds!: number | null;
}

export class JitsiSessionResponse implements JitsiSession {
  @ApiProperty({ example: 'meet.example.org' }) domain!: string;
  @ApiProperty({ description: '`jeiger-<call id>` — the only room the token admits.' })
  roomName!: string;
  @ApiProperty({ description: 'The HS256 room token Prosody verifies.' }) jwt!: string;
  @ApiProperty({
    description: 'The room with the token and the call’s configuration, ready to open.',
  })
  url!: string;
  @ApiProperty({ description: '`false` while `calls.relay_only` holds: stay on the videobridge.' })
  p2p!: boolean;
  @ApiProperty() startAudioOnly!: boolean;
}

export class CallSessionResponse implements CallSession {
  @ApiProperty({ type: CallResponse }) call!: Call;
  @ApiProperty({ type: JitsiSessionResponse }) jitsi!: JitsiSession;
  @ApiProperty({ format: 'date-time' }) credentialsExpireAt!: string;
}

export class CallPageResponse implements CallPage {
  @ApiProperty({ type: CallResponse, isArray: true }) items!: Call[];
  @ApiProperty({ nullable: true, type: String }) nextCursor!: string | null;
}

export class CallAvailabilityResponse implements CallAvailability {
  @ApiProperty() available!: boolean;
  @ApiProperty({ enum: ['flag', 'rtc_unavailable'], nullable: true })
  reason!: CallAvailability['reason'];
  @ApiProperty() video!: boolean;
  @ApiProperty({ type: Object }) limits!: CallAvailability['limits'];
}

export class CallReportResponse {
  @ApiProperty({ format: 'uuid', description: 'The Trust & Safety case the report joined.' })
  caseId!: string;
  @ApiProperty({ type: CallResponse }) call!: Call;
}

export class AdminCallStatsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 90, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}
