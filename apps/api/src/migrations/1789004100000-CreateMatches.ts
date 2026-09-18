/**
 * `matches` (P67 · `DATE-4`; PDD §5.1, §10 "Match timers"; ADR-075 §1) and
 * the copy for the three dating templates the task fires.
 *
 * One row per pair: `user_a < user_b` by a CHECK and `UNIQUE (user_a, user_b)`,
 * so "are these two matched?" is one row and a rematch reactivates it. The
 * timer is `expires_at` (the job is its mirror); `paused_at` while a party's
 * Date Mode is off; `first_message_at` once somebody wrote. The status CHECK
 * pairs `unmatched` with `unmatched_by` both ways — a row that says
 * "unmatched" names who did it, and one that does not cannot (P58's rule).
 * No foreign keys: an erased account resolves to nobody, and the dating
 * data-rights contributor deletes the rows.
 *
 * The partial index is the one the pause sweep and a listing by deadline
 * read: active, unanswered, unpaused rows by their deadline.
 *
 * The copy for the three dating templates is its own migration
 * (`1789004200000-DatingMatchNotificationCopy`), because it touches
 * `notification_templates` and a dating-only integration suite must be able
 * to apply this one without the notification tables.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateMatches1789004100000 implements MigrationInterface {
  name = 'CreateMatches1789004100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE matches (
        id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        user_a            uuid        NOT NULL,
        user_b            uuid        NOT NULL,
        status            text        NOT NULL,
        conversation_id   uuid        NULL,
        first_mover       uuid        NULL,
        first_move_bypass boolean     NOT NULL DEFAULT false,
        first_message_at  timestamptz NULL,
        expires_at        timestamptz NOT NULL,
        paused_at         timestamptz NULL,
        extend_count      int         NOT NULL DEFAULT 0,
        rematch_count     int         NOT NULL DEFAULT 0,
        unmatched_by      uuid        NULL,
        unmatched_at      timestamptz NULL,
        expired_at        timestamptz NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT matches_pair_key UNIQUE (user_a, user_b),
        CONSTRAINT matches_conversation_key UNIQUE (conversation_id),
        CONSTRAINT matches_pair_order_check CHECK (user_a < user_b),
        CONSTRAINT matches_status_check CHECK (status IN ('active', 'expired', 'unmatched')),
        CONSTRAINT matches_first_mover_check
          CHECK (first_mover IS NULL OR first_mover IN (user_a, user_b)),
        CONSTRAINT matches_unmatched_by_check
          CHECK ((status <> 'unmatched') = (unmatched_by IS NULL)),
        CONSTRAINT matches_unmatched_by_party_check
          CHECK (unmatched_by IS NULL OR unmatched_by IN (user_a, user_b)),
        CONSTRAINT matches_extend_count_check CHECK (extend_count >= 0),
        CONSTRAINT matches_rematch_count_check CHECK (rematch_count >= 0)
      )
    `);
    await queryRunner.query(`CREATE INDEX matches_user_a_idx ON matches (user_a, created_at DESC)`);
    await queryRunner.query(`CREATE INDEX matches_user_b_idx ON matches (user_b, created_at DESC)`);
    await queryRunner.query(
      `CREATE INDEX matches_running_idx ON matches (expires_at)
        WHERE status = 'active' AND first_message_at IS NULL AND paused_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE matches`);
  }
}
