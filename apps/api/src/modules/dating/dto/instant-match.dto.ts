/**
 * Instant Match (P87c · `EVT-10`) at the Nest boundary. The DTOs mirror
 * `EventDatingCodeSchema`, `InstantMatchScanSchema` and
 * `InstantMatchResultSchema` in `@jeiger/contracts`.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';

import { DatingMatchResponse } from './dating.dto.js';

export class InstantMatchEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

export class InstantMatchScanDto {
  @ApiProperty({
    description:
      'The code read off the other attendee’s screen — the bare string the QR carries, never a URL.',
  })
  @IsString()
  @Length(1, 200)
  code!: string;
}

export class EventDatingCodeResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({
    description: 'The code itself. Returned here and nowhere else; only its SHA-256 is stored.',
  })
  code!: string;
  @ApiProperty({ format: 'date-time' }) issuedAt!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: 'When a scan will be accepted; null when the event has no start.',
  })
  opensAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closesAt!: string | null;
  @ApiProperty({ description: 'Whether a scan would be accepted right now.' }) open!: boolean;
}

export class InstantMatchResultResponse {
  @ApiProperty({ type: () => DatingMatchResponse }) match!: DatingMatchResponse;
  @ApiProperty({
    description: 'False when the two were already matched; the code is spent either way.',
  })
  created!: boolean;
}
