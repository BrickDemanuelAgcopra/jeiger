/**
 * `RPS-7`'s requests and responses (P64). The wire shapes are
 * `rps-standings.ts` in `@jeiger/contracts`; these classes exist for the
 * `ValidationPipe` and Swagger, as `game.dto.ts`'s do.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  ADMIN_RPS_RESULT_FILTERS,
  LEADERBOARD_PERIODS,
  RPS_CHEAT_KINDS,
  type AdminRpsResultFilter,
  type LeaderboardPeriod,
  type RpsCheatKind,
} from '@jeiger/contracts';

export const HISTORY_PAGE_MAX = 50;
export const ADMIN_PAGE_MAX = 100;

export class HistoryQueryDto {
  @ApiPropertyOptional({ description: 'The previous page’s `nextCursor`.' })
  @IsOptional()
  @IsString()
  @Length(1, 512)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: HISTORY_PAGE_MAX, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HISTORY_PAGE_MAX)
  limit?: number;
}

export class LeaderboardQueryDto {
  @ApiPropertyOptional({ enum: LEADERBOARD_PERIODS, default: 'weekly' })
  @IsOptional()
  @IsIn(LEADERBOARD_PERIODS)
  period?: LeaderboardPeriod;

  @ApiPropertyOptional({
    description: 'ISO 3166-1 alpha-2 for a regional board; omit for the global one.',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase() : value))
  @Matches(/^[A-Z]{2}$/u, { message: 'region must be an ISO 3166-1 alpha-2 code' })
  region?: string;
}

export class AdminResultsQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_RPS_RESULT_FILTERS, default: 'all' })
  @IsOptional()
  @IsIn(ADMIN_RPS_RESULT_FILTERS)
  filter?: AdminRpsResultFilter;

  @ApiPropertyOptional({ format: 'uuid', description: 'Games of one account.' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_PAGE_MAX, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_PAGE_MAX)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class AdminCheatReportsQueryDto {
  @ApiPropertyOptional({ enum: RPS_CHEAT_KINDS })
  @IsOptional()
  @IsIn(RPS_CHEAT_KINDS)
  kind?: RpsCheatKind;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_PAGE_MAX, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_PAGE_MAX)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class AdminLeaderboardsQueryDto {
  @ApiPropertyOptional({ enum: LEADERBOARD_PERIODS, default: 'weekly' })
  @IsOptional()
  @IsIn(LEADERBOARD_PERIODS)
  period?: LeaderboardPeriod;
}

/* ----------------------------------------------------------------- responses */

export class RpsPlayerStatsResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() played!: number;
  @ApiProperty() wins!: number;
  @ApiProperty() losses!: number;
  @ApiProperty() forfeitsGiven!: number;
  @ApiProperty() forfeitsTaken!: number;
  @ApiProperty() fallbacks!: number;
  @ApiProperty() currentStreak!: number;
  @ApiProperty() bestStreak!: number;
  @ApiProperty({ format: 'date-time', nullable: true }) lastPlayedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) computedAt!: string;
}

export class RpsHistoryPageResponse {
  @ApiProperty({ description: 'Finished games, newest first, in the arena’s own shape.' })
  items!: unknown[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class RpsLeaderboardResponse {
  @ApiProperty({ enum: LEADERBOARD_PERIODS }) period!: LeaderboardPeriod;
  @ApiProperty() periodKey!: string;
  @ApiProperty({ nullable: true }) region!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true }) computedAt!: string | null;
  @ApiProperty({ description: 'Ranked rows.' }) entries!: unknown[];
  @ApiProperty({ description: 'The caller’s own rank and whether they are hidden.' })
  viewer!: unknown;
}

export class RebuildAcceptedResponse {
  @ApiProperty({ description: 'The BullMQ job id the rebuild was enqueued as.' })
  jobId!: string;
}
