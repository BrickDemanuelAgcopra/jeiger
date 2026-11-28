/**
 * The JEIGER rating — TASK-248d (`TRN-12`; PDD §8.14, PRD §12 q1453).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_rating_matches` | new: every final match handed to the rating, **once** (`match_id` is the key, so a redelivered event or a second sweep records nothing), with the fixed UTC period it was recorded in, when that period was rated and, when it was not counted, why (`excluded`: `not_final`, `not_played`, `team`, `no_account`, `same_player` — `RATING_EXCLUSIONS`). No account id is stored here |
 * | `tournament_ratings` | new: one account's Glicko-2 rating in one sport — rating, RD and volatility as `double precision` (the algorithm's own numbers; a client sees them rounded), the matches it counts, the last period that moved it and when |
 *
 * `user_id` has no foreign key, like every account id the tournament tables
 * keep (`organizer_user_id`, `captain_user_id`): erasure deletes the account's
 * rows (`TournamentDataRightsContributor`). `excluded` and `sport` carry no
 * CHECK built from a catalogue: both are written by the service from contracts
 * values, and a catalogue CHECK would have to be rewritten each time either
 * catalogue grows.
 *
 * **Backward-compatible with the release before.** Two tables it never reads.
 * `down` drops both.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class TournamentRatings1789016100000 implements MigrationInterface {
  name = 'TournamentRatings1789016100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE tournament_rating_matches (
         match_id uuid PRIMARY KEY REFERENCES tournament_matches (id) ON DELETE CASCADE,
         sport text NOT NULL,
         period bigint NOT NULL,
         recorded_at timestamptz NOT NULL DEFAULT now(),
         rated_at timestamptz,
         excluded text
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_rating_matches_pending_idx
         ON tournament_rating_matches (period, sport) WHERE rated_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE tournament_ratings (
         user_id uuid NOT NULL,
         sport text NOT NULL,
         rating double precision NOT NULL,
         rd double precision NOT NULL CONSTRAINT tournament_ratings_rd_check CHECK (rd > 0),
         volatility double precision NOT NULL
           CONSTRAINT tournament_ratings_volatility_check CHECK (volatility > 0),
         matches integer NOT NULL CONSTRAINT tournament_ratings_matches_check CHECK (matches >= 0),
         period bigint NOT NULL,
         rated_at timestamptz NOT NULL,
         PRIMARY KEY (user_id, sport)
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE tournament_ratings`);
    await queryRunner.query(`DROP TABLE tournament_rating_matches`);
  }
}
