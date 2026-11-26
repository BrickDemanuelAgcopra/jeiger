/**
 * The SQL of offline score replay (TASK-248, `TRN-6`, `TRN-7`; PRD §12 q1402).
 * Rows in, rows out; every rule is `TournamentOfflineScoreService`'s or
 * `@jeiger/contracts`' (`offlineScoreVerdict`).
 *
 * A queued item is inserted once by its client id (`ON CONFLICT DO NOTHING`:
 * a racing second copy inserts nothing and reads the first), and a conflict
 * is closed by one conditional `UPDATE` from `conflict`, so two organizers
 * resolving it at once move it once.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  MatchReportSchema,
  TournamentOfflineConflictSchema,
  TournamentOfflineScoreStatusSchema,
  type MatchReport,
  type TournamentOfflineConflict,
  type TournamentOfflineScoreStatus,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import type { Db } from './tournament.store.js';

export interface OfflineScoreRow {
  readonly id: string;
  readonly tournamentId: string;
  readonly matchId: string;
  readonly clientId: string;
  readonly userId: string | null;
  readonly seenResultId: string | null;
  readonly entryA: string;
  readonly entryB: string;
  readonly report: MatchReport;
  readonly recordedAt: Date;
  readonly status: TournamentOfflineScoreStatus;
  readonly conflict: TournamentOfflineConflict | null;
  readonly resolvedBy: string | null;
  readonly resolvedAt: Date | null;
  readonly createdAt: Date;
}

export interface NewOfflineScore {
  readonly tournamentId: string;
  readonly matchId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly seenResultId: string | null;
  readonly entryA: string;
  readonly entryB: string;
  readonly report: MatchReport;
  readonly recordedAt: Date;
  readonly status: 'applied' | 'matched' | 'conflict';
  readonly conflict: TournamentOfflineConflict | null;
}

type Raw = Record<string, unknown>;

const COLUMNS = `id, tournament_id, match_id, client_id, user_id, seen_result_id, entry_a, entry_b,
  report, recorded_at, status, conflict, resolved_by, resolved_at, created_at`;

const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : new Date(value as string | Date);

function rowOf(raw: Raw): OfflineScoreRow {
  return {
    id: String(raw['id']),
    tournamentId: String(raw['tournament_id']),
    matchId: String(raw['match_id']),
    clientId: String(raw['client_id']),
    userId: strOrNull(raw['user_id']),
    seenResultId: strOrNull(raw['seen_result_id']),
    entryA: String(raw['entry_a']),
    entryB: String(raw['entry_b']),
    report: MatchReportSchema.parse(raw['report']),
    recordedAt: new Date(raw['recorded_at'] as string | Date),
    status: TournamentOfflineScoreStatusSchema.parse(raw['status']),
    conflict:
      raw['conflict'] === null || raw['conflict'] === undefined
        ? null
        : TournamentOfflineConflictSchema.parse(raw['conflict']),
    resolvedBy: strOrNull(raw['resolved_by']),
    resolvedAt: dateOrNull(raw['resolved_at']),
    createdAt: new Date(raw['created_at'] as string | Date),
  };
}

@Injectable()
export class TournamentOfflineStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get pool(): Db {
    return this.dataSource.manager;
  }

  /** The new row, or `null` when the client id was already received. */
  async insertScore(db: Db, input: NewOfflineScore): Promise<OfflineScoreRow | null> {
    const rows = (await db.query(
      `INSERT INTO tournament_offline_scores (tournament_id, match_id, client_id, user_id, seen_result_id,
         entry_a, entry_b, report, recorded_at, status, conflict)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
       ON CONFLICT (client_id) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        input.tournamentId,
        input.matchId,
        input.clientId,
        input.userId,
        input.seenResultId,
        input.entryA,
        input.entryB,
        JSON.stringify(input.report),
        input.recordedAt,
        input.status,
        input.conflict,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }

  async scoreByClientId(db: Db, clientId: string): Promise<OfflineScoreRow | null> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_offline_scores WHERE client_id = $1`,
      [clientId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }

  async scoreById(db: Db, tournamentId: string, id: string): Promise<OfflineScoreRow | null> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_offline_scores WHERE id = $1 AND tournament_id = $2`,
      [id, tournamentId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }

  /** A tournament's queued items, oldest first; `status` narrows them. */
  async scoresOf(
    db: Db,
    tournamentId: string,
    status: TournamentOfflineScoreStatus | null,
  ): Promise<OfflineScoreRow[]> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_offline_scores
        WHERE tournament_id = $1 AND ($2::text IS NULL OR status = $2::text)
        ORDER BY created_at, id
        LIMIT 500`,
      [tournamentId, status],
    )) as Raw[];
    return rows.map(rowOf);
  }

  /** Closes a conflict as resolved or dismissed; `null` when it was no longer one. */
  async closeScore(
    db: Db,
    id: string,
    status: 'resolved' | 'dismissed',
    by: string,
    at: Date,
  ): Promise<OfflineScoreRow | null> {
    const rows = (await db.query(
      `WITH closed AS (
         UPDATE tournament_offline_scores
            SET status = $2, resolved_by = $3, resolved_at = $4
          WHERE id = $1 AND status = 'conflict'
          RETURNING ${COLUMNS})
       SELECT * FROM closed`,
      [id, status, by, at],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }
}
