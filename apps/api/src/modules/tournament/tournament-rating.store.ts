/**
 * The JEIGER rating's rows (TASK-248d, `TRN-12`, q1453): which final matches
 * were handed to the rating (`tournament_rating_matches`, one row per match,
 * the match id its key) and each account's rating per sport
 * (`tournament_ratings`). Parameterized SQL only; the tournament module's own
 * tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  MatchOutcome,
  RatingExclusion,
  TournamentEntryKind,
  TournamentSport,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import type { Db } from './tournament.store.js';

type Raw = Record<string, unknown>;

/** One account's stored rating in one sport. */
export interface StoredRatingRow {
  readonly userId: string;
  readonly sport: TournamentSport;
  readonly rating: number;
  readonly rd: number;
  readonly volatility: number;
  readonly matches: number;
  readonly period: number;
  readonly ratedAt: Date;
}

/** A recorded match waiting for its period to be rated. */
export interface PendingRatingMatch {
  readonly matchId: string;
  readonly sport: TournamentSport;
  readonly period: number;
}

/** What the rating reads of a match row. */
export interface RatingMatchFacts {
  readonly id: string;
  readonly status: string;
  readonly outcome: MatchOutcome | null;
  readonly winnerSide: 'a' | 'b' | null;
  readonly rulingRequired: boolean;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly entryKind: TournamentEntryKind;
}

const storedOf = (raw: Raw): StoredRatingRow => ({
  userId: String(raw['user_id']),
  sport: String(raw['sport']) as TournamentSport,
  rating: Number(raw['rating']),
  rd: Number(raw['rd']),
  volatility: Number(raw['volatility']),
  matches: Number(raw['matches']),
  period: Number(raw['period']),
  ratedAt: new Date(String(raw['rated_at'])),
});

/** The advisory lock every rating period is closed under, so two workers never rate one twice. */
export const RATINGS_LOCK_KEY = 'tournament-ratings';

@Injectable()
export class TournamentRatingStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get pool(): Db {
    return this.dataSource.manager;
  }

  /** The sport of the tournament a match belongs to; `null` when there is no such match. */
  async sportOfMatch(db: Db, matchId: string): Promise<TournamentSport | null> {
    const rows = (await db.query(
      `SELECT t.sport FROM tournament_matches m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id
         JOIN tournaments t ON t.id = d.tournament_id
        WHERE m.id = $1`,
      [matchId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : (String(row['sport']) as TournamentSport);
  }

  /** Records a match once; `false` when it was already recorded (a redelivery). */
  async recordMatch(
    db: Db,
    matchId: string,
    sport: TournamentSport,
    period: number,
  ): Promise<boolean> {
    const rows = (await db.query(
      `INSERT INTO tournament_rating_matches (match_id, sport, period)
       VALUES ($1, $2, $3)
       ON CONFLICT (match_id) DO NOTHING
       RETURNING match_id`,
      [matchId, sport, period],
    )) as Raw[];
    return rows.length > 0;
  }

  /**
   * The sweep's backstop: records, into `period`, final matches no event
   * recorded (a lost envelope, a path that announces nothing). Answers how many.
   */
  async recordUnrecordedFinals(db: Db, period: number, limit: number): Promise<number> {
    const rows = (await db.query(
      `INSERT INTO tournament_rating_matches (match_id, sport, period)
       SELECT m.id, t.sport, $1
         FROM tournament_matches m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id
         JOIN tournaments t ON t.id = d.tournament_id
        WHERE m.status = 'final'
          AND NOT EXISTS (SELECT 1 FROM tournament_rating_matches r WHERE r.match_id = m.id)
        ORDER BY m.id
        LIMIT $2
       ON CONFLICT (match_id) DO NOTHING
       RETURNING match_id`,
      [period, limit],
    )) as Raw[];
    return rows.length;
  }

  /** The oldest sport-period with unrated matches, before `beforePeriod`; `null` when none. */
  async oldestPendingPeriod(
    db: Db,
    beforePeriod: number,
  ): Promise<{ readonly sport: TournamentSport; readonly period: number } | null> {
    const rows = (await db.query(
      // TASK-262b: a competitive friendly game's result waits in its own table.
      `SELECT sport, period FROM (
         SELECT sport, period FROM tournament_rating_matches
          WHERE rated_at IS NULL AND period < $1
         UNION ALL
         SELECT sport, period FROM tournament_game_rating_matches
          WHERE rated_at IS NULL AND period < $1
       ) pending
        ORDER BY period, sport
        LIMIT 1`,
      [beforePeriod],
    )) as Raw[];
    const row = rows[0];
    return row === undefined
      ? null
      : { sport: String(row['sport']) as TournamentSport, period: Number(row['period']) };
  }

  /** Every unrated match of one sport-period, locked, in match-id order. */
  async pendingOf(db: Db, sport: TournamentSport, period: number): Promise<PendingRatingMatch[]> {
    const rows = (await db.query(
      `SELECT match_id, sport, period FROM tournament_rating_matches
        WHERE rated_at IS NULL AND sport = $1 AND period = $2
        ORDER BY match_id
        FOR UPDATE`,
      [sport, period],
    )) as Raw[];
    return rows.map((raw) => ({
      matchId: String(raw['match_id']),
      sport: String(raw['sport']) as TournamentSport,
      period: Number(raw['period']),
    }));
  }

  /** The match rows as they stand now, with their division's entry kind. */
  async matchFacts(db: Db, matchIds: readonly string[]): Promise<RatingMatchFacts[]> {
    if (matchIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT m.id, m.status, m.outcome, m.winner_side,
              m.ruling_required_at IS NOT NULL AS ruling, m.entry_a, m.entry_b, d.entry_kind
         FROM tournament_matches m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id
        WHERE m.id = ANY($1::uuid[])`,
      [matchIds],
    )) as Raw[];
    return rows.map((raw) => ({
      id: String(raw['id']),
      status: String(raw['status']),
      outcome: raw['outcome'] === null ? null : (String(raw['outcome']) as MatchOutcome),
      winnerSide:
        raw['winner_side'] === 'a' || raw['winner_side'] === 'b' ? raw['winner_side'] : null,
      rulingRequired: raw['ruling'] === true,
      entryA: raw['entry_a'] === null ? null : String(raw['entry_a']),
      entryB: raw['entry_b'] === null ? null : String(raw['entry_b']),
      entryKind: String(raw['entry_kind']) as TournamentEntryKind,
    }));
  }

  /**
   * TASK-262b (q1486): records a competitive friendly game's confirmed result
   * once, with its sides and winner as confirmed; `false` when already recorded.
   */
  async recordGame(
    db: Db,
    input: {
      readonly resultId: string;
      readonly eventId: string;
      readonly sport: TournamentSport;
      readonly period: number;
      readonly sideA: readonly string[];
      readonly sideB: readonly string[];
      readonly winner: 'a' | 'b';
    },
  ): Promise<boolean> {
    const rows = (await db.query(
      `INSERT INTO tournament_game_rating_matches
         (result_id, event_id, sport, period, side_a, side_b, winner)
       VALUES ($1, $2, $3, $4, $5::uuid[], $6::uuid[], $7)
       ON CONFLICT (result_id) DO NOTHING
       RETURNING result_id`,
      [
        input.resultId,
        input.eventId,
        input.sport,
        input.period,
        [...input.sideA],
        [...input.sideB],
        input.winner,
      ],
    )) as Raw[];
    return rows.length > 0;
  }

  /** TASK-262b: every unrated game result of one sport-period, locked. */
  async pendingGamesOf(
    db: Db,
    sport: TournamentSport,
    period: number,
  ): Promise<
    {
      readonly resultId: string;
      readonly sideA: string[];
      readonly sideB: string[];
      readonly winner: 'a' | 'b';
    }[]
  > {
    const rows = (await db.query(
      `SELECT result_id, side_a, side_b, winner FROM tournament_game_rating_matches
        WHERE rated_at IS NULL AND sport = $1 AND period = $2
        ORDER BY result_id
        FOR UPDATE`,
      [sport, period],
    )) as Raw[];
    return rows.map((raw) => ({
      resultId: String(raw['result_id']),
      sideA: (raw['side_a'] as unknown[]).map(String),
      sideB: (raw['side_b'] as unknown[]).map(String),
      winner: raw['winner'] === 'b' ? 'b' : 'a',
    }));
  }

  /** TASK-262b: marks one recorded game result rated. */
  async markGameRated(db: Db, resultId: string, at: Date): Promise<void> {
    await db.query(
      `UPDATE tournament_game_rating_matches SET rated_at = $2
        WHERE result_id = $1 AND rated_at IS NULL`,
      [resultId, at],
    );
  }

  /** Marks one recorded match rated (or left out, with why). */
  async markRated(
    db: Db,
    matchId: string,
    excluded: RatingExclusion | null,
    at: Date,
  ): Promise<void> {
    await db.query(
      `UPDATE tournament_rating_matches SET rated_at = $2, excluded = $3
        WHERE match_id = $1 AND rated_at IS NULL`,
      [matchId, at, excluded],
    );
  }

  /** These accounts' ratings in one sport; `forUpdate` locks them for the period's write. */
  async ratingsOf(
    db: Db,
    sport: TournamentSport | null,
    userIds: readonly string[],
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<StoredRatingRow[]> {
    if (userIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT user_id, sport, rating, rd, volatility, matches, period, rated_at
         FROM tournament_ratings
        WHERE user_id = ANY($1::uuid[]) AND ($2::text IS NULL OR sport = $2)
        ORDER BY user_id, sport${options.forUpdate === true ? ' FOR UPDATE' : ''}`,
      [userIds, sport],
    )) as Raw[];
    return rows.map(storedOf);
  }

  async upsertRating(db: Db, row: StoredRatingRow): Promise<void> {
    await db.query(
      `INSERT INTO tournament_ratings
         (user_id, sport, rating, rd, volatility, matches, period, rated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id, sport) DO UPDATE SET
         rating = EXCLUDED.rating, rd = EXCLUDED.rd, volatility = EXCLUDED.volatility,
         matches = EXCLUDED.matches, period = EXCLUDED.period, rated_at = EXCLUDED.rated_at`,
      [
        row.userId,
        row.sport,
        row.rating,
        row.rd,
        row.volatility,
        row.matches,
        row.period,
        row.ratedAt,
      ],
    );
  }

  /** Erasure: every rating of the account. */
  async deleteRatingsOf(db: Db, userId: string): Promise<number> {
    const rows = (await db.query(
      `DELETE FROM tournament_ratings WHERE user_id = $1 RETURNING sport`,
      [userId],
    )) as Raw[];
    return rows.length;
  }
}
