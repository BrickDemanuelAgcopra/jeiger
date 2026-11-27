/**
 * The SQL of aggregate divisions — golf and bowling (TASK-247, `TRN-3`,
 * `TRN-10`; PDD §8.14 "Aggregate divisions"). Rows in, rows out; every rule is
 * `TournamentScorecardService`'s or `@jeiger/contracts`' (`tournament-golf.ts`,
 * `tournament-bowling.ts`).
 *
 * A card is written by a **conditional `UPDATE … WHERE version = $n`** (or an
 * insert that a racing insert loses on `UNIQUE (entry_id, round)`), so two
 * scorers never overwrite each other unseen: the loser answers `null` and the
 * service refuses with 409 `scorecard_stale`. The stepladder is one row per
 * division moved the same way.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  BowlingAverageEntrySchema,
  GolfCourseSchema,
  GolfHandicapEntrySchema,
  StepladderGameSchema,
  type BowlingAverageEntry,
  type GolfCourse,
  type GolfHandicapEntry,
  type StepladderGame,
} from '@jeiger/contracts';
import { z } from 'zod';
import { DataSource } from 'typeorm';

import type { Db } from './tournament.store.js';

/** One entry's card for one round (`tournament_scorecards`). */
export interface ScorecardRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly entryId: string;
  readonly round: number;
  readonly startsAt: Date | null;
  readonly startHole: number | null;
  readonly group: number | null;
  readonly squad: number | null;
  readonly lane: number | null;
  readonly scores: readonly (number | null)[];
  readonly golfPlayers: readonly GolfHandicapEntry[];
  readonly bowlingPlayers: readonly BowlingAverageEntry[];
  readonly version: number;
  readonly recordedAt: Date | null;
}

/** A card's start, written by the start list. */
export interface ScorecardStart {
  readonly entryId: string;
  readonly startsAt: Date;
  readonly startHole: number | null;
  readonly group: number | null;
  readonly squad: number | null;
  readonly lane: number | null;
}

export interface StepladderRow {
  readonly divisionId: string;
  readonly tournamentId: string;
  /** Entry ids in seed order: index 0 is the top qualifier. */
  readonly finalists: readonly string[];
  /** The handicap per game each finalist carries, in the same order. */
  readonly handicaps: readonly number[];
  readonly games: readonly (StepladderGame & { readonly winner: 'a' | 'b' })[];
  readonly version: number;
}

type Raw = Record<string, unknown>;

const SCORECARD_COLUMNS = `id, tournament_id, division_id, entry_id, round, starts_at, start_hole,
  group_no, squad, lane, scores, handicaps, version, recorded_at`;

const ScoresSchema = z.array(z.int().nullable());
const GolfPlayersSchema = z.array(GolfHandicapEntrySchema);
const BowlingPlayersSchema = z.array(BowlingAverageEntrySchema);
const StoredGamesSchema = z.array(
  StepladderGameSchema.extend({ winner: z.enum(['a', 'b']) }).strict(),
);

function dateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(value as string | Date);
}

function intOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function scorecardOf(raw: Raw): ScorecardRow {
  const handicaps = raw['handicaps'];
  const golf = GolfPlayersSchema.safeParse(handicaps);
  const bowling = BowlingPlayersSchema.safeParse(handicaps);
  return {
    id: String(raw['id']),
    tournamentId: String(raw['tournament_id']),
    divisionId: String(raw['division_id']),
    entryId: String(raw['entry_id']),
    round: Number(raw['round']),
    startsAt: dateOrNull(raw['starts_at']),
    startHole: intOrNull(raw['start_hole']),
    group: intOrNull(raw['group_no']),
    squad: intOrNull(raw['squad']),
    lane: intOrNull(raw['lane']),
    scores: ScoresSchema.parse(raw['scores']),
    golfPlayers: golf.success ? golf.data : [],
    bowlingPlayers: bowling.success && !golf.success ? bowling.data : [],
    version: Number(raw['version']),
    recordedAt: dateOrNull(raw['recorded_at']),
  };
}

function stepladderOf(raw: Raw): StepladderRow {
  return {
    divisionId: String(raw['division_id']),
    tournamentId: String(raw['tournament_id']),
    finalists: z.array(z.string()).parse(raw['finalists']),
    handicaps: z.array(z.int()).parse(raw['handicaps']),
    games: StoredGamesSchema.parse(raw['games']),
    version: Number(raw['version']),
  };
}

/** The advisory-lock key of one aggregate division's cards and stepladder. */
export function scorecardsLockKey(divisionId: string): string {
  return `tournament-scorecards:${divisionId}`;
}

@Injectable()
export class TournamentScorecardStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get pool(): Db {
    return this.dataSource.manager;
  }

  /* -------------------------------------------------------------- course */

  async courseOf(db: Db, divisionId: string): Promise<GolfCourse | null> {
    const rows = (await db.query(`SELECT course FROM tournament_divisions WHERE id = $1`, [
      divisionId,
    ])) as Raw[];
    const parsed = GolfCourseSchema.safeParse(rows[0]?.['course']);
    return parsed.success ? parsed.data : null;
  }

  async setCourse(db: Db, divisionId: string, course: GolfCourse): Promise<void> {
    await db.query(
      `UPDATE tournament_divisions SET course = $2::jsonb, updated_at = now() WHERE id = $1`,
      [divisionId, JSON.stringify(course)],
    );
  }

  /* --------------------------------------------------------------- cards */

  async cardsOf(db: Db, divisionId: string): Promise<ScorecardRow[]> {
    const rows = (await db.query(
      `SELECT ${SCORECARD_COLUMNS} FROM tournament_scorecards WHERE division_id = $1
        ORDER BY round, starts_at NULLS LAST, group_no NULLS LAST, entry_id`,
      [divisionId],
    )) as Raw[];
    return rows.map(scorecardOf);
  }

  async card(db: Db, entryId: string, round: number): Promise<ScorecardRow | null> {
    const rows = (await db.query(
      `SELECT ${SCORECARD_COLUMNS} FROM tournament_scorecards WHERE entry_id = $1 AND round = $2`,
      [entryId, round],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : scorecardOf(row);
  }

  /**
   * Writes a round's starts: a card is created for an entry that has none, an
   * existing card keeps its scores and takes the new start.
   */
  async setStarts(
    db: Db,
    scope: { readonly tournamentId: string; readonly divisionId: string; readonly round: number },
    starts: readonly ScorecardStart[],
  ): Promise<void> {
    for (const start of starts) {
      // oxlint-disable-next-line no-await-in-loop -- one upsert per entry, in order
      await db.query(
        `INSERT INTO tournament_scorecards
           (tournament_id, division_id, entry_id, round, starts_at, start_hole, group_no, squad, lane)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (entry_id, round) DO UPDATE
           SET starts_at = EXCLUDED.starts_at, start_hole = EXCLUDED.start_hole,
               group_no = EXCLUDED.group_no, squad = EXCLUDED.squad, lane = EXCLUDED.lane,
               updated_at = now()`,
        [
          scope.tournamentId,
          scope.divisionId,
          start.entryId,
          scope.round,
          start.startsAt,
          start.startHole,
          start.group,
          start.squad,
          start.lane,
        ],
      );
    }
  }

  /**
   * Records a card's scores and handicap inputs from the version read: version
   * 0 is a card nobody recorded yet (none, or one the start list created), so
   * it inserts or takes that unrecorded row; any other version is a
   * conditional update. `null` when another write got there first.
   */
  async recordCard(
    db: Db,
    input: {
      readonly tournamentId: string;
      readonly divisionId: string;
      readonly entryId: string;
      readonly round: number;
      readonly scores: readonly (number | null)[];
      readonly handicaps: readonly (GolfHandicapEntry | BowlingAverageEntry)[];
      readonly version: number;
      readonly recordedBy: string;
    },
  ): Promise<ScorecardRow | null> {
    const rows =
      input.version === 0
        ? ((await db.query(
            `INSERT INTO tournament_scorecards
               (tournament_id, division_id, entry_id, round, scores, handicaps, version,
                recorded_by, recorded_at)
             VALUES ($1, $2, $3, $4, $5::smallint[], $6::jsonb, 1, $7, now())
             ON CONFLICT (entry_id, round) DO UPDATE
               SET scores = EXCLUDED.scores, handicaps = EXCLUDED.handicaps, version = 1,
                   recorded_by = EXCLUDED.recorded_by, recorded_at = now(), updated_at = now()
               WHERE tournament_scorecards.version = 0
             RETURNING ${SCORECARD_COLUMNS}`,
            [
              input.tournamentId,
              input.divisionId,
              input.entryId,
              input.round,
              input.scores,
              JSON.stringify(input.handicaps),
              input.recordedBy,
            ],
          )) as Raw[])
        : ((await db.query(
            `WITH moved AS (
               UPDATE tournament_scorecards
                  SET scores = $3::smallint[], handicaps = $4::jsonb, version = version + 1,
                      recorded_by = $5, recorded_at = now(), updated_at = now()
                WHERE entry_id = $1 AND round = $2 AND version = $6
               RETURNING ${SCORECARD_COLUMNS})
             SELECT * FROM moved`,
            [
              input.entryId,
              input.round,
              input.scores,
              JSON.stringify(input.handicaps),
              input.recordedBy,
              input.version,
            ],
          )) as Raw[]);
    const row = rows[0];
    return row === undefined ? null : scorecardOf(row);
  }

  /**
   * Erasure: the account recorded no card and seeded no stepladder any longer;
   * the cards and the ladder stand. Answers how many rows were detached.
   */
  async detachRecorder(db: Db, userId: string): Promise<number> {
    const rows = (await db.query(
      `WITH cards AS (
         UPDATE tournament_scorecards SET recorded_by = NULL WHERE recorded_by = $1 RETURNING 1),
       ladders AS (
         UPDATE tournament_stepladders SET created_by = NULL WHERE created_by = $1 RETURNING 1),
       match_cards AS (
         -- TASK-247b (q1408): a golf match card stands, without who recorded it.
         UPDATE tournament_golf_match_cards SET recorded_by = NULL
          WHERE recorded_by = $1 RETURNING 1)
       SELECT (SELECT count(*) FROM cards) + (SELECT count(*) FROM ladders)
            + (SELECT count(*) FROM match_cards) AS n`,
      [userId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0);
  }

  /* ---------------------------------------------------------- stepladder */

  async stepladderOf(db: Db, divisionId: string): Promise<StepladderRow | null> {
    const rows = (await db.query(
      `SELECT division_id, tournament_id, finalists, handicaps, games, version
         FROM tournament_stepladders WHERE division_id = $1`,
      [divisionId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : stepladderOf(row);
  }

  /** Seeds the stepladder once; `null` when one exists already. */
  async insertStepladder(
    db: Db,
    input: {
      readonly divisionId: string;
      readonly tournamentId: string;
      readonly finalists: readonly string[];
      readonly handicaps: readonly number[];
      readonly createdBy: string;
    },
  ): Promise<StepladderRow | null> {
    const rows = (await db.query(
      `INSERT INTO tournament_stepladders (division_id, tournament_id, finalists, handicaps, created_by)
       VALUES ($1, $2, $3::uuid[], $4::int[], $5)
       ON CONFLICT (division_id) DO NOTHING
       RETURNING division_id, tournament_id, finalists, handicaps, games, version`,
      [input.divisionId, input.tournamentId, input.finalists, input.handicaps, input.createdBy],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : stepladderOf(row);
  }

  /** Appends a game from the version read; `null` when another write moved it first. */
  async appendStepladderGame(
    db: Db,
    divisionId: string,
    version: number,
    game: StepladderGame & { readonly winner: 'a' | 'b' },
  ): Promise<StepladderRow | null> {
    const rows = (await db.query(
      `WITH moved AS (
         UPDATE tournament_stepladders
            SET games = games || jsonb_build_array($3::jsonb), version = version + 1,
                updated_at = now()
          WHERE division_id = $1 AND version = $2
         RETURNING division_id, tournament_id, finalists, handicaps, games, version)
       SELECT * FROM moved`,
      [divisionId, version, JSON.stringify(game)],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : stepladderOf(row);
  }
}
