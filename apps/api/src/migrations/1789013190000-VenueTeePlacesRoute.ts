/**
 * Which nine a golf booking starts on, and where it turns — TASK-243j (`RST-7`;
 * ADR-181 §3).
 *
 * - `start_nine`: `front` (hole 1) or `back` (hole 10). Every row before this
 *   task started on hole 1.
 * - `turn_time`: the back-nine tee time an 18-hole round from hole 1 reaches at
 *   the turn, where it holds the same places; null for every other round. The
 *   capacity read counts a row at its start and, on the back nine, at its turn.
 *
 * Its own migration, keyed by the booking alone, like `VenueTeePlaces`.
 *
 * **Backward-compatible.** A defaulted column and a nullable one. The release
 * before reads neither: after a rollback a back-nine row counts at its tee time
 * as if it started on hole 1 and a turn is not counted, which errs toward
 * refusing at the front and toward overfilling the back nine only for bookings
 * that release itself takes.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_TEE_NINES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueTeePlacesRoute1789013190000 implements MigrationInterface {
  name = 'VenueTeePlacesRoute1789013190000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_places
         ADD COLUMN IF NOT EXISTS start_nine text NOT NULL DEFAULT 'front',
         ADD COLUMN IF NOT EXISTS turn_time timestamptz,
         ADD CONSTRAINT venue_tee_places_start_nine_check CHECK (start_nine IN (${list(VENUE_TEE_NINES)}))`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS venue_tee_places_turn_idx
         ON venue_tee_places (business_id, venue_type_id, turn_time)
         WHERE turn_time IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS venue_tee_places_turn_idx`);
    await queryRunner.query(
      `ALTER TABLE venue_tee_places
         DROP CONSTRAINT IF EXISTS venue_tee_places_start_nine_check,
         DROP COLUMN IF EXISTS turn_time,
         DROP COLUMN IF EXISTS start_nine`,
    );
  }
}
