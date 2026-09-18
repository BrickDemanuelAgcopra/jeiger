/**
 * Snooze Mode and Incognito Mode (P71 · `DATE-7`; feature map §15; ADR-079).
 * `modules/dating`'s table.
 *
 * One row per dater who has ever snoozed or gone incognito; no row means
 * neither. The rules the CHECKs hold:
 *
 * - a snooze has a start (`snoozed_at`); its end (`snooze_until`) is `NULL`
 *   for an indefinite snooze and otherwise **after** the start;
 * - an Away status (`snooze_status_key`, a `snooze_statuses` catalogue key)
 *   exists only on a snooze — it is what a match sees *while* the person is
 *   away, so a status with no snooze would be a label about nothing;
 * - `incognito` is its own column: the two modes are independent.
 *
 * A lapsed timed snooze is not cleared by a trigger; `snoozeActive` in
 * contracts reads `snooze_until` against the clock on every read, and the
 * `snooze-end` job clears the row and resumes timers under the row lock.
 *
 * Two partial indexes serve the two read paths: the candidate engine asks
 * "who among these hundreds is snoozed or incognito?" (the primary key, then
 * the predicate) and the snooze-end sweep has none — each job names its row.
 * There is no key into `users` (the module rule); erasure deletes the row.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDatingVisibility1789005400000 implements MigrationInterface {
  name = 'CreateDatingVisibility1789005400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE dating_visibility (
        user_id           uuid        PRIMARY KEY,
        snoozed_at        timestamptz,
        snooze_until      timestamptz,
        snooze_status_key text,
        incognito         boolean     NOT NULL DEFAULT false,
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT dating_visibility_until_check
          CHECK (snooze_until IS NULL OR (snoozed_at IS NOT NULL AND snooze_until > snoozed_at)),
        CONSTRAINT dating_visibility_status_check
          CHECK (snooze_status_key IS NULL
                 OR (snoozed_at IS NOT NULL AND snooze_status_key ~ '^[a-z0-9][a-z0-9_]*$'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX dating_visibility_hidden_idx ON dating_visibility (user_id)
        WHERE snoozed_at IS NOT NULL OR incognito
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS dating_visibility`);
  }
}
