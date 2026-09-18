/**
 * "Ask match to verify" (P70 · `VER-1`; feature map §30 row 1; ADR-078).
 * `modules/dating`'s table.
 *
 * One row per match and asker: a dater may ask the other seat of a match to
 * verify their photos **once** — the primary key is the rule, so a second tap
 * (or a retried request) is a no-op rather than a second notification. The
 * foreign key into `matches` (the same module) cascades, so erasing either
 * dater's matches erases the requests on them; there is no key into `users`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMatchVerificationRequests1789005200000 implements MigrationInterface {
  name = 'CreateMatchVerificationRequests1789005200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE match_verification_requests (
        match_id     uuid        NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        requester_id uuid        NOT NULL,
        target_id    uuid        NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (match_id, requester_id),
        CONSTRAINT match_verification_requests_self_check CHECK (requester_id <> target_id)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS match_verification_requests`);
  }
}
