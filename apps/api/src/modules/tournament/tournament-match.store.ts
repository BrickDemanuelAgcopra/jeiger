/**
 * The SQL of scoring, advancement and courts (TASK-244d, `TRN-6`–`TRN-8`; PDD
 * §8.14 "Scoring"). Rows in, rows out; every rule is `TournamentMatchService`'s
 * or `@jeiger/contracts`' (`tournament-scoring.ts`).
 *
 * Methods take the `Db` they run on, so the service composes them inside one
 * `TournamentStore.transaction`. Every match write is a **conditional `UPDATE`**
 * from the statuses the service allows and the `version` it read, wrapped in a
 * CTE (TypeORM answers a bare `UPDATE … RETURNING` with `[rows, count]`, P50),
 * so a racing second write moves nothing and answers `null`. The result log is
 * insert-only (`tournament_results` refuses anything else by trigger).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  GameScoreSchema,
  MatchOutcomeSchema,
  MatchSideSchema,
  TournamentMatchStatusSchema,
  TournamentCourtGroupsSchema,
  TournamentResultKindSchema,
  TournamentStageKindSchema,
  type DrawSource,
  type GameScore,
  type MatchOutcome,
  type MatchSide,
  type TournamentCourtGroups,
  type TournamentMatchBracket,
  type TournamentMatchStatus,
  type TournamentResultKind,
  type TournamentStageKind,
  type TournamentStageStatus,
} from '@jeiger/contracts';
import { z } from 'zod';
import { DataSource } from 'typeorm';

import { bracketOf, type Db } from './tournament.store.js';

/** A match with where it sits (its division and stage) and its scoring columns. */
export interface ScoredMatchRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly stageId: string;
  readonly stageKind: TournamentStageKind;
  readonly stageOrdinal: number;
  readonly pool: number | null;
  /** A double elimination's bracket (TASK-245a, q1375); `null` for every other stage. */
  readonly bracket: TournamentMatchBracket | null;
  readonly round: number;
  readonly slot: number;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly sourceA: DrawSource;
  readonly sourceB: DrawSource;
  readonly thirdPlace: boolean;
  readonly status: TournamentMatchStatus;
  readonly winnerEntry: string | null;
  readonly winnerSide: MatchSide | null;
  readonly outcome: MatchOutcome | null;
  readonly games: readonly GameScore[];
  readonly reportedBySide: MatchSide | null;
  readonly confirmDueAt: Date | null;
  readonly rulingRequiredAt: Date | null;
  readonly courtLabel: string | null;
  readonly scheduledAt: Date | null;
  /** TASK-246 (q1385): the entry assigned to work (referee) this match. */
  readonly workEntryId: string | null;
  readonly scheduleVersion: number;
  readonly version: number;
}

/**
 * TASK-248a (q1420): the second player of one side of a rotating-partner game;
 * the side's first player is the match's own `entryA`/`entryB`.
 */
export interface MatchPartnerRow {
  readonly matchId: string;
  readonly side: MatchSide;
  readonly entryId: string;
}

/** One row of the append-only result log. */
export interface ResultRow {
  readonly id: string;
  readonly matchId: string;
  readonly kind: TournamentResultKind;
  readonly games: readonly GameScore[];
  readonly outcome: MatchOutcome;
  readonly winnerSide: MatchSide | null;
  readonly reason: string | null;
  readonly actorUserId: string | null;
  readonly createdAt: Date;
}

export interface NewResult {
  readonly matchId: string;
  readonly kind: TournamentResultKind;
  readonly games: readonly GameScore[];
  readonly outcome: MatchOutcome;
  readonly winnerSide: MatchSide | null;
  readonly reason: string | null;
  readonly actorUserId: string | null;
}

/**
 * What a match write sets; an absent field is kept. `null` clears a nullable
 * column. `bumpSchedule` adds one to `schedule_version`.
 */
export interface MatchPatch {
  readonly status?: TournamentMatchStatus;
  readonly entryA?: string | null;
  readonly entryB?: string | null;
  readonly winnerEntry?: string | null;
  readonly winnerSide?: MatchSide | null;
  readonly outcome?: MatchOutcome | null;
  readonly games?: readonly GameScore[];
  readonly reportedBySide?: MatchSide | null;
  readonly confirmDueAt?: Date | null;
  readonly rulingRequiredAt?: Date | null;
  readonly courtLabel?: string | null;
  readonly scheduledAt?: Date | null;
  readonly workEntryId?: string | null;
  readonly bumpSchedule?: boolean;
}

/** The column each patch field writes, and how its value is bound. */
const PATCH_COLUMNS: readonly {
  readonly field: Exclude<keyof MatchPatch, 'bumpSchedule'>;
  readonly column: string;
  readonly cast: string;
  readonly bind: (value: unknown) => unknown;
}[] = [
  { field: 'status', column: 'status', cast: 'text', bind: (value) => value },
  { field: 'entryA', column: 'entry_a', cast: 'uuid', bind: (value) => value },
  { field: 'entryB', column: 'entry_b', cast: 'uuid', bind: (value) => value },
  { field: 'winnerEntry', column: 'winner_entry', cast: 'uuid', bind: (value) => value },
  { field: 'winnerSide', column: 'winner_side', cast: 'text', bind: (value) => value },
  { field: 'outcome', column: 'outcome', cast: 'text', bind: (value) => value },
  { field: 'games', column: 'games', cast: 'jsonb', bind: (value) => JSON.stringify(value) },
  { field: 'reportedBySide', column: 'reported_by_side', cast: 'text', bind: (value) => value },
  { field: 'confirmDueAt', column: 'confirm_due_at', cast: 'timestamptz', bind: (value) => value },
  {
    field: 'rulingRequiredAt',
    column: 'ruling_required_at',
    cast: 'timestamptz',
    bind: (value) => value,
  },
  { field: 'courtLabel', column: 'court_label', cast: 'text', bind: (value) => value },
  { field: 'scheduledAt', column: 'scheduled_at', cast: 'timestamptz', bind: (value) => value },
  { field: 'workEntryId', column: 'work_entry_id', cast: 'uuid', bind: (value) => value },
];

type Raw = Record<string, unknown>;

const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string | Date);
const GamesSchema = z.array(GameScoreSchema);

function sideOrNull(value: unknown): MatchSide | null {
  return value === null || value === undefined ? null : MatchSideSchema.parse(value);
}

export function scoredMatchOf(raw: Raw): ScoredMatchRow {
  return {
    id: String(raw['id']),
    tournamentId: String(raw['tournament_id']),
    divisionId: String(raw['division_id']),
    stageId: String(raw['stage_id']),
    stageKind: TournamentStageKindSchema.parse(raw['stage_kind']),
    stageOrdinal: Number(raw['stage_ordinal']),
    pool: raw['pool'] === null || raw['pool'] === undefined ? null : Number(raw['pool']),
    bracket: bracketOf(raw['bracket']),
    round: Number(raw['round']),
    slot: Number(raw['slot']),
    entryA: strOrNull(raw['entry_a']),
    entryB: strOrNull(raw['entry_b']),
    sourceA: raw['source_a'] as DrawSource,
    sourceB: raw['source_b'] as DrawSource,
    thirdPlace: raw['third_place'] === true,
    status: TournamentMatchStatusSchema.parse(raw['status']),
    winnerEntry: strOrNull(raw['winner_entry']),
    winnerSide: sideOrNull(raw['winner_side']),
    outcome:
      raw['outcome'] === null || raw['outcome'] === undefined
        ? null
        : MatchOutcomeSchema.parse(raw['outcome']),
    games: GamesSchema.parse(raw['games'] ?? []),
    reportedBySide: sideOrNull(raw['reported_by_side']),
    confirmDueAt: dateOrNull(raw['confirm_due_at']),
    rulingRequiredAt: dateOrNull(raw['ruling_required_at']),
    courtLabel: strOrNull(raw['court_label']),
    scheduledAt: dateOrNull(raw['scheduled_at']),
    workEntryId: strOrNull(raw['work_entry_id']),
    scheduleVersion: Number(raw['schedule_version'] ?? 0),
    version: Number(raw['version'] ?? 0),
  };
}

function resultOf(raw: Raw): ResultRow {
  return {
    id: String(raw['id']),
    matchId: String(raw['match_id']),
    kind: TournamentResultKindSchema.parse(raw['kind']),
    games: GamesSchema.parse(raw['games'] ?? []),
    outcome: MatchOutcomeSchema.parse(raw['outcome']),
    winnerSide: sideOrNull(raw['winner_side']),
    reason: strOrNull(raw['reason']),
    actorUserId: strOrNull(raw['actor_user_id']),
    createdAt: new Date(raw['created_at'] as string | Date),
  };
}

/** Every column a `ScoredMatchRow` reads, from `m` (matches), `s` (stages), `d` (divisions). */
const SCORED_COLUMNS = `m.id, d.tournament_id, s.division_id, m.stage_id, s.kind AS stage_kind,
  s.ordinal AS stage_ordinal, m.pool, m.bracket, m.round, m.slot, m.entry_a, m.entry_b, m.source_a,
  m.source_b, m.third_place, m.status, m.winner_entry, m.winner_side, m.outcome, m.games,
  m.reported_by_side, m.confirm_due_at, m.ruling_required_at, m.court_label, m.scheduled_at,
  m.work_entry_id, m.schedule_version, m.version`;

const SCORED_FROM = `tournament_matches m
  JOIN tournament_stages s ON s.id = m.stage_id
  JOIN tournament_divisions d ON d.id = s.division_id`;

/**
 * The match columns an `UPDATE … RETURNING` hands back. The outer query must read
 * the new values from here: a statement's main query sees the snapshot from
 * before its data-modifying CTE, so re-selecting the table would answer the old row.
 */
const MATCH_RETURNING = `m.id, m.stage_id, m.pool, m.bracket, m.round, m.slot, m.entry_a, m.entry_b,
  m.source_a, m.source_b, m.third_place, m.status, m.winner_entry, m.winner_side, m.outcome,
  m.games, m.reported_by_side, m.confirm_due_at, m.ruling_required_at, m.court_label,
  m.scheduled_at, m.work_entry_id, m.schedule_version, m.version`;

const RESULT_COLUMNS = `id, match_id, kind, games, outcome, winner_side, reason, actor_user_id,
  created_at`;

/** The advisory-lock key under which one division's matches are scored and advanced. */
export function matchesLockKey(divisionId: string): string {
  return `tournament-matches:${divisionId}`;
}

/** The advisory-lock key under which one tournament's courts and times are set. */
export function scheduleLockKey(tournamentId: string): string {
  return `tournament-schedule:${tournamentId}`;
}

@Injectable()
export class TournamentMatchStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The pool's manager, for a read outside a transaction. */
  get pool(): Db {
    return this.dataSource.manager;
  }

  async matchesOfTournament(db: Db, tournamentId: string): Promise<ScoredMatchRow[]> {
    const rows = (await db.query(
      `SELECT ${SCORED_COLUMNS} FROM ${SCORED_FROM}
        WHERE d.tournament_id = $1
        ORDER BY d.ordinal, s.ordinal, COALESCE(m.pool, -1), m.round, m.slot`,
      [tournamentId],
    )) as Raw[];
    return rows.map(scoredMatchOf);
  }

  async matchesOfDivision(db: Db, divisionId: string): Promise<ScoredMatchRow[]> {
    const rows = (await db.query(
      `SELECT ${SCORED_COLUMNS} FROM ${SCORED_FROM}
        WHERE s.division_id = $1
        ORDER BY s.ordinal, COALESCE(m.pool, -1), m.round, m.slot`,
      [divisionId],
    )) as Raw[];
    return rows.map(scoredMatchOf);
  }

  /** One match of a tournament; `forUpdate` locks the match row only. */
  async matchById(
    db: Db,
    tournamentId: string,
    matchId: string,
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<ScoredMatchRow | null> {
    const rows = (await db.query(
      `SELECT ${SCORED_COLUMNS} FROM ${SCORED_FROM}
        WHERE m.id = $1 AND d.tournament_id = $2${options.forUpdate === true ? ' FOR UPDATE OF m' : ''}`,
      [matchId, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : scoredMatchOf(row);
  }

  /**
   * Writes `patch` onto a match still in one of `from` at `version`; `null`
   * when it moved in between (the caller answers 409). Bumps `version`.
   */
  async updateMatch(
    db: Db,
    matchId: string,
    expected: { readonly from: readonly TournamentMatchStatus[]; readonly version: number },
    patch: MatchPatch,
  ): Promise<ScoredMatchRow | null> {
    const params: unknown[] = [matchId, [...expected.from], expected.version];
    const sets: string[] = [];
    for (const column of PATCH_COLUMNS) {
      if (!(column.field in patch)) continue;
      const value = patch[column.field];
      if (value === undefined) continue;
      params.push(value === null ? null : column.bind(value));
      sets.push(`${column.column} = $${String(params.length)}::${column.cast}`);
    }
    if (patch.bumpSchedule === true) sets.push('schedule_version = m.schedule_version + 1');
    sets.push('version = m.version + 1', 'updated_at = now()');
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_matches m SET ${sets.join(', ')}
          WHERE m.id = $1 AND m.status = ANY($2::text[]) AND m.version = $3
          RETURNING ${MATCH_RETURNING})
       SELECT m.*, d.tournament_id, s.division_id, s.kind AS stage_kind, s.ordinal AS stage_ordinal
         FROM changed m
         JOIN tournament_stages s ON s.id = m.stage_id
         JOIN tournament_divisions d ON d.id = s.division_id`,
      params,
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : scoredMatchOf(row);
  }

  async insertResult(db: Db, input: NewResult): Promise<ResultRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_results (match_id, kind, games, outcome, winner_side, reason,
         actor_user_id)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
       RETURNING ${RESULT_COLUMNS}`,
      [
        input.matchId,
        input.kind,
        JSON.stringify(input.games),
        input.outcome,
        input.winnerSide,
        input.reason,
        input.actorUserId,
      ],
    )) as Raw[];
    return resultOf(rows[0] ?? {});
  }

  /** Each match's log, oldest first. */
  async resultsOf(db: Db, matchIds: readonly string[]): Promise<ResultRow[]> {
    if (matchIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT ${RESULT_COLUMNS} FROM tournament_results
        WHERE match_id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [matchIds],
    )) as Raw[];
    return rows.map(resultOf);
  }

  /** Reports past their confirmation deadline (the sweep's backstop). */
  async overdueConfirmations(
    db: Db,
    now: Date,
    limit: number,
  ): Promise<{ readonly tournamentId: string; readonly matchId: string }[]> {
    const rows = (await db.query(
      `SELECT d.tournament_id, m.id FROM ${SCORED_FROM}
        WHERE m.status = 'awaiting_confirmation' AND m.confirm_due_at <= $1
        ORDER BY m.confirm_due_at LIMIT $2`,
      [now, limit],
    )) as Raw[];
    return rows.map((row) => ({
      tournamentId: String(row['tournament_id']),
      matchId: String(row['id']),
    }));
  }

  /**
   * TASK-246 (q1384): the tournament's shared-floor groups; `[]` when none (or
   * when a stored value no longer parses, which only a hand edit could cause).
   */
  async courtGroupsOf(db: Db, tournamentId: string): Promise<TournamentCourtGroups> {
    const rows = (await db.query(`SELECT court_groups FROM tournaments WHERE id = $1`, [
      tournamentId,
    ])) as Raw[];
    const parsed = TournamentCourtGroupsSchema.safeParse(rows[0]?.['court_groups'] ?? []);
    return parsed.success ? parsed.data : [];
  }

  async setCourtGroups(db: Db, tournamentId: string, groups: TournamentCourtGroups): Promise<void> {
    await db.query(
      `UPDATE tournaments SET court_groups = $2::jsonb, updated_at = now() WHERE id = $1`,
      [tournamentId, JSON.stringify(groups)],
    );
  }

  async setStageStatus(db: Db, stageId: string, status: TournamentStageStatus): Promise<void> {
    await db.query(`UPDATE tournament_stages SET status = $2 WHERE id = $1 AND status <> $2`, [
      stageId,
      status,
    ]);
  }

  /** TASK-248: a stage's `settings` jsonb as stored (a Swiss stage's rounds and byes). */
  async stageSettings(db: Db, stageId: string): Promise<unknown> {
    const rows = (await db.query(`SELECT settings FROM tournament_stages WHERE id = $1`, [
      stageId,
    ])) as Raw[];
    return rows[0]?.['settings'] ?? null;
  }

  /**
   * TASK-248a (q1420): the partners of these matches — the second player of a
   * side of a rotating-partner game (`tournament_match_partners`); none for any
   * other match.
   */
  async partnersOf(db: Db, matchIds: readonly string[]): Promise<MatchPartnerRow[]> {
    if (matchIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT match_id, side, entry_id FROM tournament_match_partners
        WHERE match_id = ANY($1::uuid[]) ORDER BY match_id, side`,
      [matchIds],
    )) as Raw[];
    return rows.map((raw) => ({
      matchId: String(raw['match_id']),
      side: raw['side'] === 'b' ? 'b' : 'a',
      entryId: String(raw['entry_id']),
    }));
  }

  /**
   * TASK-248a: writes one round's partners onto the matches the same transaction
   * just inserted, found by their stage, round and slot.
   */
  async insertPartners(
    db: Db,
    stageId: string,
    round: number,
    partners: readonly {
      readonly slot: number;
      readonly side: MatchSide;
      readonly entryId: string;
    }[],
  ): Promise<void> {
    if (partners.length === 0) return;
    await db.query(
      `INSERT INTO tournament_match_partners (match_id, side, entry_id)
       SELECT m.id, p.side, p.entry_id
         FROM jsonb_to_recordset($3::jsonb) AS p(slot int, side text, entry_id uuid)
         JOIN tournament_matches m ON m.stage_id = $1 AND m.round = $2 AND m.slot = p.slot
                                  AND m.pool IS NULL`,
      [
        stageId,
        round,
        JSON.stringify(
          partners.map((row) => ({ slot: row.slot, side: row.side, entry_id: row.entryId })),
        ),
      ],
    );
  }

  /** TASK-248: replaces a stage's `settings` (a Swiss stage after a round is paired). */
  async setStageSettings(db: Db, stageId: string, settings: unknown): Promise<void> {
    await db.query(`UPDATE tournament_stages SET settings = $2::jsonb WHERE id = $1`, [
      stageId,
      JSON.stringify(settings),
    ]);
  }
}
