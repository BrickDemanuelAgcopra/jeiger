/**
 * `rps_games` and `rps_cycles` — PDD §5.2, P58 · `RPS-3`, `RPS-5`, `RPS-6`
 * (ADR-066).
 *
 * **p1 is the challenger; p2 is the challengee.** The columns are positional
 * because PDD §5.2 writes them that way, and the domain is seat-named because
 * one of the `rps.double_no_pick` policies is called `challengee_wins`. The
 * mapping is asserted in `RpsGameStore`, which is the only code that touches
 * either name.
 *
 * No foreign key reaches `events`, `users` or `event_participants`: module
 * boundaries (CLAUDE.md). `rps_cycles.game_id` does reference `rps_games`,
 * because both are this module's.
 */

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { RpsFallbackReason, RpsGameState, RpsScore } from '@jeiger/contracts';

@Entity({ name: 'rps_games' })
export class RpsGameRow {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Unique: PDD §9.2 matchmakes by event id, so an event has at most one game. */
  @Index('rps_games_event_unique', { unique: true })
  @Column({ name: 'event_id', type: 'uuid' })
  eventId!: string;

  /** Seat p1. */
  @Column({ name: 'challenger_id', type: 'uuid' })
  challengerId!: string;

  /** Seat p2. */
  @Column({ name: 'challengee_id', type: 'uuid' })
  challengeeId!: string;

  /**
   * Frozen from `rps.best_of` and `rps.cycle_minutes` when the game is created.
   *
   * Copied onto the row rather than read live, for the reason a fee is
   * effective-dated: an administrator raising `rps.cycle_minutes` at noon must
   * not silently extend a window two people are already playing against, and a
   * match that started as best-of-3 must not become best-of-5 between cycles.
   */
  @Column({ name: 'best_of', type: 'int' })
  bestOf!: number;

  @Column({ name: 'cycle_minutes', type: 'int' })
  cycleMinutes!: number;

  @Column({ type: 'text' })
  state!: RpsGameState;

  /** 0 until the first cycle opens. */
  @Column({ name: 'current_cycle', type: 'int' })
  currentCycle!: number;

  /**
   * The next number `rps_game_log` will be written at, allocated under this
   * row's lock — see `GameService.nextSeq`.
   */
  @Column({ name: 'log_seq', type: 'int' })
  logSeq!: number;

  @Column({ name: 'score_json', type: 'jsonb' })
  score!: RpsScore;

  @Column({ name: 'winner_id', type: 'uuid', nullable: true })
  winnerId!: string | null;

  /** Set when the match was taken by forfeit rather than by play. */
  @Column({ name: 'forfeited_by', type: 'uuid', nullable: true })
  forfeitedBy!: string | null;

  /** The Colyseus room, once P59 opens one. Null until then. */
  @Column({ name: 'room_id', type: 'text', nullable: true })
  roomId!: string | null;

  @Column({ name: 'fallback_reason', type: 'text', nullable: true })
  fallbackReason!: RpsFallbackReason | null;

  @Column({ name: 'fallback_at', type: 'timestamptz', nullable: true })
  fallbackAt!: Date | null;

  /**
   * When the first cycle opened.
   *
   * The outage clock runs from the later of this and the last heartbeat, so a
   * deployment with no game server at all falls back after the grace rather
   * than immediately (ADR-066).
   */
  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'rps_cycles' })
export class RpsCycleRow {
  @PrimaryColumn({ name: 'game_id', type: 'uuid' })
  gameId!: string;

  /** Monotonic within the game. A replayed window is a new number, not a rewrite. */
  @PrimaryColumn({ name: 'cycle_no', type: 'int' })
  cycleNo!: number;

  @Column({ name: 'opens_at', type: 'timestamptz' })
  opensAt!: Date;

  /** PDD §9.2's authoritative deadline. Redis mirrors it; this is the truth. */
  @Column({ name: 'closes_at', type: 'timestamptz' })
  closesAt!: Date;

  @Column({ name: 'p1_commit', type: 'text', nullable: true })
  p1Commit!: string | null;

  @Column({ name: 'p2_commit', type: 'text', nullable: true })
  p2Commit!: string | null;

  @Column({ name: 'p1_reveal', type: 'text', nullable: true })
  p1Reveal!: string | null;

  @Column({ name: 'p2_reveal', type: 'text', nullable: true })
  p2Reveal!: string | null;

  /**
   * The nonce each pick was hashed with.
   *
   * Without it the stored commit can never be checked again, and a log of
   * unverifiable assertions is not what `RPS-6` asks for.
   */
  @Column({ name: 'p1_reveal_nonce', type: 'text', nullable: true })
  p1RevealNonce!: string | null;

  @Column({ name: 'p2_reveal_nonce', type: 'text', nullable: true })
  p2RevealNonce!: string | null;

  /** An `RpsCycleResolution`. Null exactly while `resolvedAt` is null. */
  @Column({ name: 'result_json', type: 'jsonb', nullable: true })
  result!: unknown;

  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  /**
   * P84c's trash-talk line, or `null`.
   *
   * Platform copy about how this cycle ended, shown to **both** seats — never a
   * message one player composed for the other, which is what `RpsRoomEmote`'s
   * id-not-text rule exists to prevent (PRD §12 q340). Written once by a job
   * after the cycle resolved, and never rewritten: a line two players have
   * already read cannot become a different line.
   */
  @Column({ name: 'banter', type: 'text', nullable: true })
  banter!: string | null;

  /** Written with `banter`, so "not answered yet" and "declined" differ. */
  @Column({ name: 'banter_at', type: 'timestamptz', nullable: true })
  banterAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
