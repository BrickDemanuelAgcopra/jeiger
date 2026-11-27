/**
 * `tournament_golf_match_cards` — one card per golf match-play match (TASK-247b,
 * `TRN-10`; PRD §12 q1408). Rows in, rows out; every rule is
 * `TournamentGolfMatchService`'s or `@jeiger/contracts`' (`golfMatchDecision`).
 *
 * Written like a scorecard (`TournamentScorecardStore.recordCard`): version 0
 * inserts (a racing insert loses on the primary key), any later version moves
 * the row by a conditional `UPDATE … WHERE version = $n`; the loser answers
 * `null` and the service refuses with 409 `scorecard_stale`.
 */

import { Injectable } from '@nestjs/common';
import { GolfMatchCardPlayerInputSchema, type GolfMatchCardPlayerInput } from '@jeiger/contracts';
import { z } from 'zod';

import type { Db } from './tournament.store.js';

export interface GolfMatchCardRow {
  readonly matchId: string;
  readonly divisionId: string;
  readonly a: readonly GolfMatchCardPlayerInput[];
  readonly b: readonly GolfMatchCardPlayerInput[];
  readonly version: number;
  readonly recordedAt: Date | null;
}

const SidesSchema = z
  .object({
    a: z.array(GolfMatchCardPlayerInputSchema),
    b: z.array(GolfMatchCardPlayerInputSchema),
  })
  .strict();

const COLUMNS = 'match_id, division_id, sides, version, recorded_at';

interface Raw {
  match_id: string;
  division_id: string;
  sides: unknown;
  version: number;
  recorded_at: Date | null;
}

function rowOf(raw: Raw): GolfMatchCardRow {
  const sides = SidesSchema.parse(raw.sides);
  return {
    matchId: raw.match_id,
    divisionId: raw.division_id,
    a: sides.a,
    b: sides.b,
    version: Number(raw.version),
    recordedAt: raw.recorded_at === null ? null : new Date(raw.recorded_at),
  };
}

@Injectable()
export class TournamentGolfMatchStore {
  async cardOf(db: Db, matchId: string): Promise<GolfMatchCardRow | null> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_golf_match_cards WHERE match_id = $1`,
      [matchId],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }

  /** The card as it now stands, from the version read; `null` when another write won. */
  async write(
    db: Db,
    input: {
      readonly matchId: string;
      readonly tournamentId: string;
      readonly divisionId: string;
      readonly a: readonly GolfMatchCardPlayerInput[];
      readonly b: readonly GolfMatchCardPlayerInput[];
      readonly version: number;
      readonly recordedBy: string;
    },
  ): Promise<GolfMatchCardRow | null> {
    const sides = JSON.stringify({ a: input.a, b: input.b });
    const rows =
      input.version === 0
        ? ((await db.query(
            `INSERT INTO tournament_golf_match_cards
               (match_id, tournament_id, division_id, sides, version, recorded_by, recorded_at)
             VALUES ($1, $2, $3, $4::jsonb, 1, $5, now())
             ON CONFLICT (match_id) DO NOTHING
             RETURNING ${COLUMNS}`,
            [input.matchId, input.tournamentId, input.divisionId, sides, input.recordedBy],
          )) as Raw[])
        : ((await db.query(
            `WITH moved AS (
               UPDATE tournament_golf_match_cards
                  SET sides = $2::jsonb, version = version + 1, recorded_by = $3,
                      recorded_at = now(), updated_at = now()
                WHERE match_id = $1 AND version = $4
               RETURNING ${COLUMNS})
             SELECT * FROM moved`,
            [input.matchId, sides, input.recordedBy, input.version],
          )) as Raw[]);
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }
}
