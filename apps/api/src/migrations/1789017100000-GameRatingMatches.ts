/**
 * Competitive friendly games in the JEIGER rating — TASK-262b (`EVT-24`,
 * `TRN-12`; PRD §12 q1486, owner 2026-12-04: "Competitive only").
 *
 * `tournament_game_rating_matches`: a confirmed result of a competitive
 * friendly game, recorded once (`result_id`, the event module's row — no
 * foreign key across the module line), with its sides and winner as they were
 * confirmed (a result is never edited), in the rating period it arrived in.
 * The period close rates these beside `tournament_rating_matches` in one
 * Glicko-2 batch. Its own table, so the tournament match ledger's key and
 * every reader of it are unchanged.
 *
 * **Backward-compatible with the release before.** A new table it never reads.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_SPORTS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class GameRatingMatches1789017100000 implements MigrationInterface {
  name = 'GameRatingMatches1789017100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE tournament_game_rating_matches (
         result_id uuid PRIMARY KEY,
         event_id uuid NOT NULL,
         sport text NOT NULL,
         period integer NOT NULL,
         side_a uuid[] NOT NULL,
         side_b uuid[] NOT NULL,
         winner text NOT NULL,
         recorded_at timestamptz NOT NULL DEFAULT now(),
         rated_at timestamptz,
         excluded text,
         CONSTRAINT tournament_game_rating_matches_sport_check
           CHECK (sport IN (${list(TOURNAMENT_SPORTS)})),
         CONSTRAINT tournament_game_rating_matches_winner_check CHECK (winner IN ('a', 'b')),
         CONSTRAINT tournament_game_rating_matches_sides_check
           CHECK (cardinality(side_a) > 0 AND cardinality(side_b) > 0)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_game_rating_matches_pending_idx
         ON tournament_game_rating_matches (period, sport) WHERE rated_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_game_rating_matches`);
  }
}
