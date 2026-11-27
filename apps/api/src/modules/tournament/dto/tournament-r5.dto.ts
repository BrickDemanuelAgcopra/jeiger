/**
 * The DTOs of TASK-248 (R5): circuits, offline score replay and its
 * reconciliation. Each body is shape-checked here and parsed by its strict
 * contracts schema in the controller from a plain object of the fields the
 * route reads, never from the DTO instance (TASK-196).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  TOURNAMENT_CIRCUIT_DESCRIPTION_MAX,
  TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX,
  TOURNAMENT_CIRCUIT_NAME_MAX,
  TOURNAMENT_OFFLINE_BATCH_MAX,
  TOURNAMENT_OFFLINE_RESOLUTIONS,
  TOURNAMENT_OFFLINE_SCORE_STATUSES,
  type TournamentOfflineScoreStatus,
} from '@jeiger/contracts';

import { TournamentParamDto } from './tournament.dto.js';

/* ---------------------------------------------------------------- circuits */

export class TournamentCircuitParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  circuitId!: string;
}

export class TournamentCircuitStopParamDto extends TournamentCircuitParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  stopId!: string;
}

export class TournamentCircuitDto {
  @ApiProperty({ minLength: 1, maxLength: TOURNAMENT_CIRCUIT_NAME_MAX })
  @IsString()
  @Length(1, TOURNAMENT_CIRCUIT_NAME_MAX)
  name!: string;

  @ApiPropertyOptional({ maxLength: TOURNAMENT_CIRCUIT_DESCRIPTION_MAX, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(TOURNAMENT_CIRCUIT_DESCRIPTION_MAX)
  description?: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '`places` (points per place), `participation`, `bestOf` (`TournamentCircuitPointsSchema`).',
  })
  @IsObject()
  points!: Record<string, unknown>;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'A venue league you run (TASK-243m) whose season this circuit is.',
  })
  @IsOptional()
  @IsUUID('4')
  venueLeagueId?: string | null;
}

export class TournamentCircuitStopDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  tournamentId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  divisionId!: string;
}

/** TASK-248b (q1426): the week of the circuit's venue league a stop is played in. */
export class TournamentCircuitStopWeekDto {
  @ApiProperty({
    type: 'integer',
    minimum: 1,
    maximum: TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX,
    nullable: true,
    description: 'A week of the circuit’s venue league, or `null` to name none.',
  })
  @ValidateIf((body: TournamentCircuitStopWeekDto) => body.week !== null)
  @IsInt()
  @Min(1)
  @Max(TOURNAMENT_CIRCUIT_LEAGUE_WEEK_MAX)
  week!: number | null;
}

/* ------------------------------------------------------------ offline scores */

export class TournamentOfflineScoreParamDto extends TournamentParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  scoreId!: string;
}

export class TournamentOfflineBatchDto {
  @ApiProperty({
    type: 'array',
    minItems: 1,
    maxItems: TOURNAMENT_OFFLINE_BATCH_MAX,
    items: { type: 'object', additionalProperties: true },
    description:
      'Each: `clientId`, `matchId`, `version`, `entryA`, `entryB`, `report`, `recordedAt` ' +
      '(`TournamentOfflineScoreItemSchema`).',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TOURNAMENT_OFFLINE_BATCH_MAX)
  @IsObject({ each: true })
  items!: Record<string, unknown>[];
}

export class TournamentOfflineListQueryDto {
  @ApiPropertyOptional({ enum: TOURNAMENT_OFFLINE_SCORE_STATUSES, default: 'conflict' })
  @IsOptional()
  @IsIn(TOURNAMENT_OFFLINE_SCORE_STATUSES)
  status?: TournamentOfflineScoreStatus;
}

export class TournamentOfflineResolutionDto {
  @ApiProperty({ enum: TOURNAMENT_OFFLINE_RESOLUTIONS })
  @IsIn(TOURNAMENT_OFFLINE_RESOLUTIONS)
  action!: (typeof TOURNAMENT_OFFLINE_RESOLUTIONS)[number];

  @ApiPropertyOptional({ minLength: 1, maxLength: 500, description: 'Required to apply.' })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  reason?: string;
}
