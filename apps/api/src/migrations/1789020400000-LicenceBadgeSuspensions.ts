/**
 * TASK-327 · `PAGE-2`, `VER-2`: a Verified License badge taken away because
 * the paid right behind it ended, remembered so it can come back.
 *
 * While `verification.license_requires_plan` is on, the daily licence sweep
 * clears `businesses.license_verified_at` for a listing whose plan and
 * add-ons no longer grant `licenses`. The licence itself is untouched — its
 * verification stays `approved` — so one row here per listing says "this
 * badge was earned and is being withheld", with the instant it had been
 * earned. When the right returns (or the switch goes off) the sweep puts that
 * instant back, provided an approved, unexpired licence still stands, and
 * deletes the row.
 *
 * A table of its own rather than a column on `businesses`: a dozen suites load
 * that entity against hand-listed migrations and none of them reads this.
 * Additive, and unread by the release before it, so a rollback is safe: a
 * badge suspended by this release simply stays suspended until it rolls
 * forward again.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LicenceBadgeSuspensions1789020400000 implements MigrationInterface {
  name = 'LicenceBadgeSuspensions1789020400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE licence_badge_suspensions (
        business_id       uuid PRIMARY KEY REFERENCES businesses (id) ON DELETE CASCADE,
        -- What license_verified_at held when the badge was withheld.
        badge_verified_at timestamptz NOT NULL,
        suspended_at      timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Give every withheld badge back first: with the table gone nothing could.
    await queryRunner.query(`
      UPDATE businesses b
         SET license_verified_at = s.badge_verified_at
        FROM licence_badge_suspensions s
       WHERE b.id = s.business_id
         AND b.license_verified_at IS NULL
         AND EXISTS (
           SELECT 1 FROM verifications v
            WHERE v.subject_type = 'business' AND v.subject_id = b.id
              AND v.kind = 'license' AND v.status = 'approved'
              AND (v.expires_at IS NULL OR v.expires_at > now())
         )
    `);
    await queryRunner.query(`DROP TABLE licence_badge_suspensions`);
  }
}
