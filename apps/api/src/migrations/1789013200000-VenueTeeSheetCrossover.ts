/**
 * Two-tee (crossover) starts on a golf tee sheet — TASK-243k (`RST-7`; ADR-181 §3).
 *
 * `crossover`: 18-hole rounds start on hole 10 as well as hole 1 and cross to
 * the other nine at the turn (`turn_min`, TASK-243j), which a crossover sheet
 * must state. A round from hole 10 is a `venue_tee_places` row with
 * `start_nine = 'back'` and a `turn_time` on the front nine, so the places table
 * needs no change.
 *
 * **Backward-compatible.** A defaulted column the release before never reads.
 * After a rollback a back-nine 18-hole row's turn is counted on the back nine
 * (the release before reads every turn as a back-nine one) and not at hole 1 —
 * it errs toward refusing on the back nine and lets the front-nine tee time it
 * crosses to be sold once more, only until the course clears the switch.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueTeeSheetCrossover1789013200000 implements MigrationInterface {
  name = 'VenueTeeSheetCrossover1789013200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_sheets
         ADD COLUMN IF NOT EXISTS crossover boolean NOT NULL DEFAULT false,
         ADD CONSTRAINT venue_tee_sheets_crossover_check CHECK (NOT crossover OR turn_min IS NOT NULL)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_tee_sheets
         DROP CONSTRAINT IF EXISTS venue_tee_sheets_crossover_check,
         DROP COLUMN IF EXISTS crossover`,
    );
  }
}
