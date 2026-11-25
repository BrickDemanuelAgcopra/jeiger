/**
 * The turn on a golf tee sheet — TASK-243j (`RST-7`; ADR-181 §3).
 *
 * `turn_min`: minutes from the first tee to the tenth. Set, the course has two
 * nines and a back-nine start (hole 10) at each tee time; null, one start, as
 * every sheet saved before this task.
 *
 * **Backward-compatible.** A nullable column; the release before never reads it,
 * so a rollback sells one start per tee time again.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_TEE_TURN_MAX, VENUE_TEE_TURN_MIN } from '@jeiger/contracts';

export class VenueTeeSheetTurn1789013180000 implements MigrationInterface {
  name = 'VenueTeeSheetTurn1789013180000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_sheets
         ADD COLUMN IF NOT EXISTS turn_min smallint,
         ADD CONSTRAINT venue_tee_sheets_turn_check
           CHECK (turn_min IS NULL OR turn_min BETWEEN ${VENUE_TEE_TURN_MIN} AND ${VENUE_TEE_TURN_MAX})`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_sheets
         DROP CONSTRAINT IF EXISTS venue_tee_sheets_turn_check,
         DROP COLUMN IF EXISTS turn_min`,
    );
  }
}
