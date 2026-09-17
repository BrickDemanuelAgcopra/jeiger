/**
 * What the game routes take and return (`RPS-3`, `RPS-6`; P58).
 *
 * The wire shapes are `@jeiger/contracts`' — `RpsCommitHashSchema` and
 * `RpsNonceSchema` are the ones P12b wrote for the client messages, so the
 * validation a room applies and the validation the API applies are the same
 * rule rather than two that agree today.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, Matches } from 'class-validator';
import {
  RPS_HANDS,
  RPS_RENDER_MODES,
  type RpsHandKind,
  type RpsRenderMode,
} from '@jeiger/contracts';

/** 64 lower-case hex — a SHA-256 digest. */
const HEX_64 = /^[0-9a-f]{64}$/u;
/** 32–128 lower-case hex, matching `RpsNonceSchema`. */
const HEX_NONCE = /^[0-9a-f]{32,128}$/u;

export class CommitPickDto {
  @ApiProperty({ description: 'sha256(pick || nonce), lower-case hex.' })
  @IsString()
  @Matches(HEX_64, { message: 'commit must be a lower-case hex sha256 digest' })
  commit!: string;
}

export class RevealPickDto {
  @ApiProperty({ enum: RPS_HANDS })
  @IsIn(RPS_HANDS)
  pick!: RpsHandKind;

  @ApiProperty({ description: 'The nonce that was hashed with the pick.' })
  @IsString()
  @Matches(HEX_NONCE, { message: 'nonce must be 32–128 lower-case hex characters' })
  nonce!: string;
}

export class GameIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsString()
  gameId!: string;
}

/* ----------------------------------------------------------------- responses */

export class RoomTokenResponse {
  @ApiProperty({ description: 'A short-lived JWT for the Colyseus room (PDD §9.2).' })
  token!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ description: 'Where the room lives.' })
  url!: string;
}

export class GameCycleResponse {
  @ApiProperty() cycleNo!: number;
  @ApiProperty({ format: 'date-time' }) opensAt!: string;
  @ApiProperty({ format: 'date-time' }) closesAt!: string;
  @ApiProperty({ description: 'Whether this viewer has committed.' }) committed!: boolean;
  @ApiProperty({ description: 'Whether this viewer has revealed.' }) revealed!: boolean;
  @ApiPropertyOptional({ description: 'Set once the cycle is decided.' })
  result?: unknown;
}

/**
 * The `rps.*` rows a client renders by (P62 · TASK-062; PDD §9.3, §21).
 *
 * A narrow read on the module that owns the keys, so the browser and the app
 * hold no product rule as a constant and no other module reads `rps.*`.
 */
export class RpsClientRulesResponse {
  @ApiProperty({ enum: RPS_RENDER_MODES, description: '`rps.render_mode`.' })
  renderMode!: RpsRenderMode;

  @ApiProperty({ type: [Number], description: '`rps.reminders`, minutes before close.' })
  reminders!: readonly number[];

  @ApiProperty({ description: '`rps.outage_grace_minutes`.' })
  outageGraceMinutes!: number;
}

export class GameViewResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() state!: string;
  @ApiProperty({ description: 'Which seat the caller holds.' }) seat!: string;
  @ApiProperty() bestOf!: number;
  @ApiProperty({ description: 'Wins, from the caller’s side.' }) myScore!: number;
  @ApiProperty() opponentScore!: number;
  @ApiPropertyOptional({ type: GameCycleResponse }) currentCycle?: GameCycleResponse;
  @ApiPropertyOptional({ description: 'Set once the match is decided.' })
  outcome?: 'win' | 'loss';
  @ApiProperty({ type: RpsClientRulesResponse }) rules!: RpsClientRulesResponse;
}

export class CommitAcceptedResponse {
  @ApiProperty() cycleNo!: number;
  @ApiProperty({ description: 'True once both seats have committed.' }) bothCommitted!: boolean;
}

export class RevealAcceptedResponse {
  @ApiProperty() cycleNo!: number;
  @ApiProperty({ description: 'True when this reveal decided the cycle.' }) resolved!: boolean;
}
