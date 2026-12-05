/**
 * A party's date poll — TASK-260 (`EVT-24`, PRD §12 q1486, after Partiful).
 *
 * `event_date_polls`: the host's two to five dates and the one picked (null
 * while open). `event_date_poll_votes`: which of them each invited person can
 * make, one row per person (`u:<user id>`), replaced on every vote. Beside the
 * event, their own tables.
 *
 * **Backward-compatible with the release before.** New tables it never reads.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EventDatePolls1789017200000 implements MigrationInterface {
  name = 'EventDatePolls1789017200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE event_date_polls (
         event_id uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
         options timestamptz[] NOT NULL,
         picked integer,
         created_by uuid NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT event_date_polls_options_check
           CHECK (cardinality(options) BETWEEN 2 AND 5),
         CONSTRAINT event_date_polls_picked_check
           CHECK (picked IS NULL OR (picked >= 0 AND picked < cardinality(options)))
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE event_date_poll_votes (
         event_id uuid NOT NULL REFERENCES event_date_polls (event_id) ON DELETE CASCADE,
         voter_key text NOT NULL,
         options integer[] NOT NULL,
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (event_id, voter_key)
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_date_poll_votes`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_date_polls`);
  }
}
