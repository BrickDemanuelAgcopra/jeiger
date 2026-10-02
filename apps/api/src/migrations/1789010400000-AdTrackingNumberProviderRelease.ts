/**
 * A tracking number given back locally before its provider has taken it back
 * (q1011 · `ADS-3`; feature map §26 row 4).
 *
 * - **`ad_tracking_numbers.provider_released_at`** — when the telephony
 *   provider accepted the release. `released_at` is set first, so a number the
 *   organization gives back stops forwarding at once even when the provider
 *   refuses; the daily sweep retries every row released here and not there.
 *   Rows released before this column existed were released at the provider
 *   first (the old order), so they are backfilled from `released_at`.
 *
 * Backward-compatible with the release before it (`docs/RELEASE.md`): a
 * nullable column it never reads. A rollback writes `released_at` alone after
 * a successful provider call, which leaves such a row pending here, and the
 * roll forward's sweep asks the provider once more — a release of a number it
 * already took back is logged and retried, never a second number lost.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AdTrackingNumberProviderRelease1789010400000 implements MigrationInterface {
  name = 'AdTrackingNumberProviderRelease1789010400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE ad_tracking_numbers ADD COLUMN provider_released_at timestamptz`,
    );
    await queryRunner.query(
      `UPDATE ad_tracking_numbers SET provider_released_at = released_at
        WHERE released_at IS NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE ad_tracking_numbers ADD CONSTRAINT ad_tracking_numbers_provider_release_check
        CHECK (provider_released_at IS NULL OR released_at IS NOT NULL)
    `);
    await queryRunner.query(
      `CREATE INDEX ad_tracking_numbers_provider_pending_idx
         ON ad_tracking_numbers (released_at)
         WHERE released_at IS NOT NULL AND provider_released_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ad_tracking_numbers_provider_pending_idx`);
    await queryRunner.query(
      `ALTER TABLE ad_tracking_numbers DROP CONSTRAINT IF EXISTS ad_tracking_numbers_provider_release_check`,
    );
    await queryRunner.query(
      `ALTER TABLE ad_tracking_numbers DROP COLUMN IF EXISTS provider_released_at`,
    );
  }
}
