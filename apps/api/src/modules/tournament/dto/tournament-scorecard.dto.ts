/**
 * The DTOs of aggregate divisions — golf and bowling (TASK-247). Each body is
 * shape-checked here and parsed by its strict contracts schema in the
 * controller, from the fields actually sent (`asSubmitted`), never from the
 * DTO instance (TASK-196).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { BOWLING_GAME_MAX } from '@jeiger/contracts';

import { TournamentDivisionParamDto } from './tournament.dto.js';

export class TournamentRoundParamDto extends TournamentDivisionParamDto {
  @ApiProperty({ minimum: 1, maximum: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  round!: number;
}

export class TournamentScorecardParamDto extends TournamentRoundParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  entryId!: string;
}

export class TournamentGolfCourseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The tee played: validated by `GolfCourseSchema`.',
  })
  @IsObject()
  course!: Record<string, unknown>;
}

export class TournamentScorecardDto {
  @ApiProperty({ enum: ['golf', 'bowling'] })
  @IsIn(['golf', 'bowling'])
  sport!: 'golf' | 'bowling';

  @ApiProperty({
    type: 'array',
    items: { type: 'integer', nullable: true },
    description: 'Strokes per hole (0 = no score returned) or game totals; null = not entered.',
  })
  @IsArray()
  scores!: (number | null)[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Each player’s entered Handicap Index (with source and date) or bowling average.',
  })
  @IsArray()
  @IsObject({ each: true })
  players!: Record<string, unknown>[];

  @ApiProperty({ minimum: 0, description: 'The card’s version as read (0 = not recorded yet).' })
  @IsInt()
  @Min(0)
  version!: number;
}

export class TournamentStartListDto {
  @ApiProperty({ enum: ['tee_times', 'shotgun', 'lanes'] })
  @IsIn(['tee_times', 'shotgun', 'lanes'])
  start!: 'tee_times' | 'shotgun' | 'lanes';

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  firstTeeAt?: string;

  @ApiPropertyOptional({ minimum: 4, maximum: 30 })
  @IsOptional()
  @IsInt()
  intervalMinutes?: number;

  @ApiPropertyOptional({ type: 'array', items: { type: 'integer' } })
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  tees?: number[];

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  at?: string;

  @ApiPropertyOptional({ enum: [1, 2] })
  @IsOptional()
  @IsInt()
  groupsPerHole?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  firstSquadAt?: string;

  @ApiPropertyOptional({ minimum: 30, maximum: 480 })
  @IsOptional()
  @IsInt()
  squadMinutes?: number;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @IsInt()
  firstLane?: number;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @IsInt()
  pairs?: number;
}

/** TASK-247b (q1408): a golf match-play card — each side's players; parsed by its strict schema. */
export class TournamentGolfMatchCardDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Side A’s players: an entered Handicap Index (source, date) and strokes per hole.',
  })
  @IsArray()
  @IsObject({ each: true })
  a!: Record<string, unknown>[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Side B’s players, the same way.',
  })
  @IsArray()
  @IsObject({ each: true })
  b!: Record<string, unknown>[];

  @ApiProperty({ minimum: 0, description: 'The card’s version as read (0 = not recorded yet).' })
  @IsInt()
  @Min(0)
  version!: number;
}

/** TASK-247b (q1412): the course and its golf offer a round's tee sheet is asked of. */
export class TournamentVenueHoldDto {
  @ApiProperty({ format: 'uuid', description: 'The golf course (a business).' })
  @IsUUID()
  businessId!: string;

  @ApiProperty({ format: 'uuid', description: 'The course’s golf venue type (its tee sheet).' })
  @IsUUID()
  venueTypeId!: string;
}

export class TournamentVenueHoldParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  tournamentId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  bookingId!: string;
}

export class TournamentStepladderGameDto {
  @ApiProperty({ minimum: 0, maximum: BOWLING_GAME_MAX })
  @IsInt()
  @Min(0)
  @Max(BOWLING_GAME_MAX)
  a!: number;

  @ApiProperty({ minimum: 0, maximum: BOWLING_GAME_MAX })
  @IsInt()
  @Min(0)
  @Max(BOWLING_GAME_MAX)
  b!: number;

  @ApiPropertyOptional({ enum: ['a', 'b'], nullable: true })
  @IsOptional()
  @IsIn(['a', 'b'])
  winner?: 'a' | 'b' | null;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;
}
