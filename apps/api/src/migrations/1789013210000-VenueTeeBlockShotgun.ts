/**
 * Shotgun blocks on a golf tee sheet — TASK-243l (`RST-7`; ADR-181 §3).
 *
 * - `venue_tee_blocks.reason` gains `shotgun`: an accepted shotgun outing
 *   closes the sheet for the round's length, like a tournament.
 * - `venue_tee_blocks.booking_id`: the outing's booking, so its acceptance
 *   writes one block however often it is retried (a partial unique index).
 *
 * **Backward-compatible.** The CHECK only widens (re-created in the watched
 * `${list(X)}` form) and the new column is nullable. The release before reads
 * an unknown reason as `other` (`VenueTeeBlockReasonSchema.catch`), and still
 * closes the tee times it covers, because every block closes them alike.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_TEE_BLOCK_REASONS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueTeeBlockShotgun1789013210000 implements MigrationInterface {
  name = 'VenueTeeBlockShotgun1789013210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_blocks
         DROP CONSTRAINT IF EXISTS venue_tee_blocks_reason_check,
         ADD CONSTRAINT venue_tee_blocks_reason_check CHECK (reason IN (${list(VENUE_TEE_BLOCK_REASONS)})),
         ADD COLUMN IF NOT EXISTS booking_id uuid`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS venue_tee_blocks_booking_key
         ON venue_tee_blocks (booking_id) WHERE booking_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM venue_tee_blocks WHERE reason = 'shotgun'`);
    await queryRunner.query(`DROP INDEX IF EXISTS venue_tee_blocks_booking_key`);
    await queryRunner.query(
      `ALTER TABLE venue_tee_blocks
         DROP COLUMN IF EXISTS booking_id,
         DROP CONSTRAINT IF EXISTS venue_tee_blocks_reason_check,
         ADD CONSTRAINT venue_tee_blocks_reason_check
           CHECK (reason IN ('closure', 'tournament', 'maintenance', 'other'))`,
    );
  }
}
