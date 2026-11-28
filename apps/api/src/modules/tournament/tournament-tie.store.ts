/**
 * `tournament_tie_rubbers` — the rubbers of a table tennis team tie, one row
 * each, append-only (TASK-245b, `TRN-7`, `TRN-10`; PRD §12 q1441). Rows in,
 * rows out; every rule is `TournamentTieService`'s or `@jeiger/contracts`'
 * (`teamTieState`).
 *
 * A rubber is written once: `(match_id, rubber)` is unique and a racing second
 * insert answers `null` (the service refuses it as recorded). A trigger refuses
 * every UPDATE and DELETE except erasure forgetting `actor_user_id`.
 */

import { Injectable } from '@nestjs/common';
import {
  GameScoreSchema,
  MatchOutcomeSchema,
  MatchSideSchema,
  type GameScore,
  type MatchOutcome,
  type MatchSide,
} from '@jeiger/contracts';
import { z } from 'zod';

import type { Db } from './tournament.store.js';

export interface TieRubberRow {
  readonly id: string;
  readonly matchId: string;
  readonly rubber: number;
  readonly outcome: MatchOutcome;
  readonly games: readonly GameScore[];
  readonly winnerSide: MatchSide;
  readonly createdAt: Date;
}

const COLUMNS = 'id, match_id, rubber, outcome, games, winner_side, created_at';

interface Raw {
  id: string;
  match_id: string;
  rubber: number;
  outcome: string;
  games: unknown;
  winner_side: string;
  created_at: Date;
}

function rowOf(raw: Raw): TieRubberRow {
  return {
    id: raw.id,
    matchId: raw.match_id,
    rubber: Number(raw.rubber),
    outcome: MatchOutcomeSchema.parse(raw.outcome),
    games: z.array(GameScoreSchema).parse(raw.games),
    winnerSide: MatchSideSchema.parse(raw.winner_side),
    createdAt: new Date(raw.created_at),
  };
}

@Injectable()
export class TournamentTieStore {
  /** A tie's rubbers in playing order. */
  async rubbersOf(db: Db, matchId: string): Promise<TieRubberRow[]> {
    const rows = (await db.query(
      `SELECT ${COLUMNS} FROM tournament_tie_rubbers WHERE match_id = $1 ORDER BY rubber`,
      [matchId],
    )) as Raw[];
    return rows.map(rowOf);
  }

  /** The rubber as recorded; `null` when it already was. */
  async insert(
    db: Db,
    input: {
      readonly matchId: string;
      readonly rubber: number;
      readonly outcome: MatchOutcome;
      readonly games: readonly GameScore[];
      readonly winnerSide: MatchSide;
      readonly actorUserId: string;
    },
  ): Promise<TieRubberRow | null> {
    const rows = (await db.query(
      `INSERT INTO tournament_tie_rubbers
         (match_id, rubber, outcome, games, winner_side, actor_user_id)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (match_id, rubber) DO NOTHING
       RETURNING ${COLUMNS}`,
      [
        input.matchId,
        input.rubber,
        input.outcome,
        JSON.stringify(input.games.map((game) => ({ a: game.a, b: game.b }))),
        input.winnerSide,
        input.actorUserId,
      ],
    )) as Raw[];
    const row = rows[0];
    return row === undefined ? null : rowOf(row);
  }
}
