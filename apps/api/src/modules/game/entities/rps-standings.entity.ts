/**
 * `RPS-7`'s four derived tables — P64 · TASK-064 (ADR-072). Every row here
 * is recomputed from `rps_games`/`rps_cycles` and the game log, never a
 * source of truth: dropping all four and running the job once restores them.
 * The migration header says what each column is for.
 */

import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import type { LeaderboardPeriod, RpsCheatKind } from '@jeiger/contracts';

@Entity({ name: 'rps_player_stats' })
export class RpsPlayerStatsRow {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'int', default: 0 })
  played!: number;

  @Column({ type: 'int', default: 0 })
  wins!: number;

  @Column({ type: 'int', default: 0 })
  losses!: number;

  @Column({ name: 'forfeits_given', type: 'int', default: 0 })
  forfeitsGiven!: number;

  @Column({ name: 'forfeits_taken', type: 'int', default: 0 })
  forfeitsTaken!: number;

  @Column({ type: 'int', default: 0 })
  fallbacks!: number;

  @Column({ name: 'current_streak', type: 'int', default: 0 })
  currentStreak!: number;

  @Column({ name: 'best_streak', type: 'int', default: 0 })
  bestStreak!: number;

  @Column({ name: 'last_played_at', type: 'timestamptz', nullable: true })
  lastPlayedAt!: Date | null;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;
}

/** The global board's `region_key`. A country's is its ISO code. */
export const GLOBAL_REGION_KEY = '';

@Entity({ name: 'rps_leaderboards' })
export class RpsLeaderboardRow {
  @PrimaryColumn({ type: 'text' })
  period!: LeaderboardPeriod;

  @PrimaryColumn({ name: 'period_key', type: 'text' })
  periodKey!: string;

  @PrimaryColumn({ name: 'region_key', type: 'text' })
  regionKey!: string;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt!: Date;

  @Column({ name: 'hidden_count', type: 'int', default: 0 })
  hiddenCount!: number;

  @Column({ name: 'eligible_count', type: 'int', default: 0 })
  eligibleCount!: number;
}

@Entity({ name: 'rps_leaderboard_entries' })
export class RpsLeaderboardEntryRow {
  @PrimaryColumn({ type: 'text' })
  period!: LeaderboardPeriod;

  @PrimaryColumn({ name: 'period_key', type: 'text' })
  periodKey!: string;

  @PrimaryColumn({ name: 'region_key', type: 'text' })
  regionKey!: string;

  @PrimaryColumn({ type: 'int' })
  rank!: number;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'int' })
  wins!: number;

  @Column({ type: 'int' })
  played!: number;

  @Column({ name: 'win_rate_pct', type: 'int' })
  winRatePct!: number;
}

@Entity({ name: 'rps_cheat_reports' })
export class RpsCheatReportRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'game_id', type: 'uuid' })
  gameId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  kind!: RpsCheatKind;

  @Column({ type: 'text' })
  detail!: string;

  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId!: string | null;

  @Column({ name: 'detected_at', type: 'timestamptz' })
  detectedAt!: Date;
}
