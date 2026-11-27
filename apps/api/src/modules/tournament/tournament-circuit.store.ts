/**
 * The SQL of season circuits (TASK-248, `TRN-3`; PRD §12 q1400, q1401). Rows
 * in, rows out; the table is `@jeiger/contracts`' `circuitTable`, computed on
 * read, never stored.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  TournamentCircuitPointsSchema,
  TournamentFormatSchema,
  TournamentStatusSchema,
  type TournamentCircuitPoints,
  type TournamentFormat,
  type TournamentStatus,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import type { Db } from './tournament.store.js';

export interface CircuitRow {
  readonly id: string;
  readonly organizerUserId: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly points: TournamentCircuitPoints;
  readonly venueLeagueId: string | null;
  readonly createdAt: Date;
}

export interface CircuitStopRow {
  readonly id: string;
  readonly circuitId: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly tournamentTitle: string;
  readonly divisionName: string;
  readonly format: TournamentFormat;
  readonly startsAt: Date;
  readonly tournamentStatus: TournamentStatus;
  /** TASK-248b (q1426): the circuit's venue-league week the stop is played in, or `null`. */
  readonly leagueWeek: number | null;
}

/** TASK-248b (q1426): a stop that names a league week, as the scheduler reads it. */
export interface StopLeagueWeekRow {
  readonly stopId: string;
  readonly circuitId: string;
  readonly divisionId: string;
  readonly venueLeagueId: string | null;
  readonly leagueWeek: number;
}

export interface CircuitInput {
  readonly name: string;
  readonly description: string | null;
  readonly points: TournamentCircuitPoints;
  readonly venueLeagueId: string | null;
}

type Raw = Record<string, unknown>;

const COLUMNS = 'id, organizer_user_id, name, description, points, venue_league_id, created_at';

const strOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function circuitOf(raw: Raw): CircuitRow {
  return {
    id: String(raw['id']),
    organizerUserId: strOrNull(raw['organizer_user_id']),
    name: String(raw['name']),
    description: strOrNull(raw['description']),
    points: TournamentCircuitPointsSchema.parse(raw['points']),
    venueLeagueId: strOrNull(raw['venue_league_id']),
    createdAt: new Date(raw['created_at'] as string | Date),
  };
}

function stopOf(raw: Raw): CircuitStopRow {
  return {
    id: String(raw['id']),
    circuitId: String(raw['circuit_id']),
    tournamentId: String(raw['tournament_id']),
    divisionId: String(raw['division_id']),
    tournamentTitle: String(raw['title']),
    divisionName: String(raw['division_name']),
    format: TournamentFormatSchema.parse(raw['format']),
    startsAt: new Date(raw['starts_at'] as string | Date),
    tournamentStatus: TournamentStatusSchema.parse(raw['status']),
    leagueWeek:
      raw['league_week'] === null || raw['league_week'] === undefined
        ? null
        : Number(raw['league_week']),
  };
}

@Injectable()
export class TournamentCircuitStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  get pool(): Db {
    return this.dataSource.manager;
  }

  async transaction<T>(run: (db: Db) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => run(manager));
  }

  async insertCircuit(db: Db, organizerUserId: string, input: CircuitInput): Promise<CircuitRow> {
    const rows = (await db.query(
      `INSERT INTO tournament_circuits (organizer_user_id, name, description, points, venue_league_id)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING ${COLUMNS}`,
      [
        organizerUserId,
        input.name,
        input.description,
        JSON.stringify(input.points),
        input.venueLeagueId,
      ],
    )) as Raw[];
    return circuitOf(rows[0] ?? {});
  }

  async updateCircuit(db: Db, id: string, input: CircuitInput): Promise<CircuitRow | null> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_circuits
            SET name = $2, description = $3, points = $4::jsonb, venue_league_id = $5,
                updated_at = now()
          WHERE id = $1
          RETURNING ${COLUMNS})
       SELECT * FROM changed`,
      [id, input.name, input.description, JSON.stringify(input.points), input.venueLeagueId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : circuitOf(row);
  }

  async circuitById(
    db: Db,
    id: string,
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<CircuitRow | null> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_circuits WHERE id = $1${options.forUpdate === true ? ' FOR UPDATE' : ''}`,
      [id],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : circuitOf(row);
  }

  /** An organizer's circuits, newest first, with how many stops each links. */
  async circuitsOf(
    db: Db,
    organizerUserId: string,
  ): Promise<(CircuitRow & { readonly stops: number })[]> {
    const rows = (await db.query(
      `SELECT ${COLUMNS.split(', ')
        .map((column) => `c.${column}`)
        .join(', ')},
              (SELECT count(*)::int FROM tournament_circuit_stops s WHERE s.circuit_id = c.id) AS stops
         FROM tournament_circuits c
        WHERE c.organizer_user_id = $1
        ORDER BY c.created_at DESC, c.id
        LIMIT 200`,
      [organizerUserId],
    )) as Raw[];
    return rows.map((raw) => Object.assign(circuitOf(raw), { stops: Number(raw['stops'] ?? 0) }));
  }

  /** A circuit's stops in the order their tournaments start. */
  async stopsOf(db: Db, circuitId: string): Promise<CircuitStopRow[]> {
    const rows = (await db.query(
      `SELECT s.id, s.circuit_id, s.tournament_id, s.division_id, t.title, d.name AS division_name,
              d.format, t.starts_at, t.status, s.league_week
         FROM tournament_circuit_stops s
         JOIN tournaments t ON t.id = s.tournament_id
         JOIN tournament_divisions d ON d.id = s.division_id
        WHERE s.circuit_id = $1
        ORDER BY t.starts_at, d.ordinal, s.id`,
      [circuitId],
    )) as Raw[];
    return rows.map(stopOf);
  }

  /** `null` when the division is already a stop of the circuit. */
  async insertStop(
    db: Db,
    circuitId: string,
    tournamentId: string,
    divisionId: string,
  ): Promise<string | null> {
    const rows = (await db.query(
      `INSERT INTO tournament_circuit_stops (circuit_id, tournament_id, division_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (circuit_id, division_id) DO NOTHING
       RETURNING id`,
      [circuitId, tournamentId, divisionId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : String(row['id']);
  }

  async deleteStop(db: Db, circuitId: string, stopId: string): Promise<boolean> {
    const rows = (await db.query(
      `WITH gone AS (
         DELETE FROM tournament_circuit_stops WHERE id = $1 AND circuit_id = $2 RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [stopId, circuitId],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0) > 0;
  }

  /**
   * TASK-248b (q1426): names (or, with `null`, clears) the league week a stop
   * is played in; `false` when the circuit has no such stop.
   */
  async setStopWeek(
    db: Db,
    circuitId: string,
    stopId: string,
    week: number | null,
  ): Promise<boolean> {
    const rows = (await db.query(
      `WITH changed AS (
         UPDATE tournament_circuit_stops SET league_week = $3
          WHERE id = $1 AND circuit_id = $2
          RETURNING 1)
       SELECT count(*)::int AS n FROM changed`,
      [stopId, circuitId, week],
    )) as Raw[];
    return Number(rows[0]?.['n'] ?? 0) > 0;
  }

  /** TASK-248b (q1426): a circuit's league changed, so no stop names a week of it. */
  async clearStopWeeks(db: Db, circuitId: string): Promise<void> {
    await db.query(
      `UPDATE tournament_circuit_stops SET league_week = NULL
        WHERE circuit_id = $1 AND league_week IS NOT NULL`,
      [circuitId],
    );
  }

  /**
   * TASK-248b (q1426): every stop of these divisions that names a league week,
   * with its circuit's league — what the scheduler holds a stop's matches to.
   */
  async leagueWeeksOf(db: Db, divisionIds: readonly string[]): Promise<StopLeagueWeekRow[]> {
    if (divisionIds.length === 0) return [];
    const rows = (await db.query(
      `SELECT s.id, s.circuit_id, s.division_id, c.venue_league_id, s.league_week
         FROM tournament_circuit_stops s
         JOIN tournament_circuits c ON c.id = s.circuit_id
        WHERE s.division_id = ANY($1::uuid[]) AND s.league_week IS NOT NULL
        ORDER BY s.division_id, s.id`,
      [[...divisionIds]],
    )) as Raw[];
    return rows.map((raw) => ({
      stopId: String(raw['id']),
      circuitId: String(raw['circuit_id']),
      divisionId: String(raw['division_id']),
      venueLeagueId: strOrNull(raw['venue_league_id']),
      leagueWeek: Number(raw['league_week']),
    }));
  }
}
