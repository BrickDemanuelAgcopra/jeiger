/**
 * TASK-125 (PRD §12 q678, q684) · a `profiles` row for every account that has
 * none.
 *
 * From this release `IdentityEvents.registered` creates the row at
 * registration (`PROFILE_BOOTSTRAP`). Accounts made before it have no row until
 * their first profile edit, so their invitations say "The organizer" and their
 * `/u/:userId` is "Page not found". This gives each of them the row
 * registration now gives: the name they registered with, and
 * `NEW_ACCOUNT_PROFILE_PRIVACY` (written out below, because a migration must
 * not change meaning when the contracts constant later does).
 *
 * `deleted` accounts are left alone: they are waiting for erasure.
 *
 * ## Reversible, and backward-compatible with v0.7.2
 *
 * v0.7.2 reads and writes these rows exactly as it does a row a profile edit
 * created, so a `helm rollback` needs no `down`. `down` exists to take the
 * backfill out again: `profile_backfill_q678` records which rows this created,
 * and `down` deletes only those that nobody has touched since (`updated_at`
 * still equals `created_at` and no field has an answer), then drops the
 * ledger. A row a person has edited is theirs and stays.
 *
 * The ledger holds account ids only and cascades on erasure, so it never
 * outlives an account.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `NEW_ACCOUNT_PROFILE_PRIVACY` at the time of this migration. */
const NEW_ACCOUNT_PRIVACY = JSON.stringify({
  hideGroups: true,
  hideInterests: true,
  dmControl: 'anyone',
  hideStats: true,
  hideFromLeaderboard: true,
  allowProfileSharing: true,
});

export class BackfillProfileRows1789012100000 implements MigrationInterface {
  name = 'BackfillProfileRows1789012100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE profile_backfill_q678 (
        user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `COMMENT ON TABLE profile_backfill_q678 IS 'TASK-125: profiles rows BackfillProfileRows created, so its down removes only those. Account ids only.'`,
    );
    await queryRunner.query(
      `WITH created AS (
         INSERT INTO profiles (user_id, display_name, privacy_json)
         SELECT u.id, NULLIF(btrim(u.display_name), ''), $1::jsonb
           FROM users u
          WHERE u.status <> 'deleted'
            AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = u.id)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING user_id
       )
       INSERT INTO profile_backfill_q678 (user_id) SELECT user_id FROM created`,
      [NEW_ACCOUNT_PRIVACY],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM profiles p
       USING profile_backfill_q678 b
       WHERE p.user_id = b.user_id
         AND p.updated_at = p.created_at
         AND NOT EXISTS (SELECT 1 FROM profile_field_values v WHERE v.user_id = p.user_id)`);
    await queryRunner.query(`DROP TABLE profile_backfill_q678`);
  }
}
