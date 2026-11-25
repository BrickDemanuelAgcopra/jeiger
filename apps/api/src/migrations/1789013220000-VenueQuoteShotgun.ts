/**
 * A quote's shotgun start — TASK-243l (`RST-7`; ADR-181 §4).
 *
 * `venue_booking_quotes.shotgun`: the round (9 or 18 holes) and the groups per
 * starting hole of a golf outing that tees off all at once; null for any other
 * quote. Its shape is `VenueQuoteShotgunSchema`, read back through it.
 *
 * **Backward-compatible.** A nullable column the release before never reads; a
 * shotgun quote sent before a rollback reads there as a plain quote, and the
 * block its acceptance wrote stays on the sheet.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueQuoteShotgun1789013220000 implements MigrationInterface {
  name = 'VenueQuoteShotgun1789013220000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_booking_quotes
         ADD COLUMN IF NOT EXISTS shotgun jsonb,
         ADD CONSTRAINT venue_booking_quotes_shotgun_check
           CHECK (shotgun IS NULL OR jsonb_typeof(shotgun) = 'object')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_booking_quotes
         DROP CONSTRAINT IF EXISTS venue_booking_quotes_shotgun_check,
         DROP COLUMN IF EXISTS shotgun`,
    );
  }
}
