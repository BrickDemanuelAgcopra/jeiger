/**
 * A friendly game's scores — TASK-262 (`EVT-24`, PRD §12 q1486).
 *
 * `event_game_results`: one row per result somebody playing entered — the
 * round, the two sides, the score — and who confirmed it. Rows are never
 * edited but for the confirmation, set once (`confirmed_at IS NULL` in the
 * write); a correction is a new row. Beside the event, its own table.
 *
 * **Backward-compatible with the release before.** A new table it never reads.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EventGameResults1789017000000 implements MigrationInterface {
  name = 'EventGameResults1789017000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE event_game_results (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         event_id uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
         round integer NOT NULL,
         sides jsonb NOT NULL,
         score jsonb NOT NULL,
         entered_by uuid NOT NULL,
         confirmed_by uuid,
         confirmed_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT event_game_results_round_check CHECK (round BETWEEN 1 AND 50),
         CONSTRAINT event_game_results_sides_check CHECK (jsonb_typeof(sides) = 'array'),
         CONSTRAINT event_game_results_score_check CHECK (jsonb_typeof(score) = 'array'),
         CONSTRAINT event_game_results_confirmed_check
           CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
         CONSTRAINT event_game_results_other_confirms_check
           CHECK (confirmed_by IS NULL OR confirmed_by <> entered_by)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX event_game_results_event_idx ON event_game_results (event_id, created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_game_results`);
  }
}
