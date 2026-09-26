/**
 * TASK-092g · feature map §39 "Visibility boosts … Boost SKUs,
 * duration/multiplier" — the dating half (ADR-126).
 *
 * A Spotlight credit bought from a pack with its own terms runs at that pack's
 * multiplier, so the window records it: `dating_spotlights.multiplier`, `NULL`
 * meaning the viewer's region's `dating.spotlight_multiplier` exactly as every
 * window before this migration did. Its own file beside the wallet's
 * (`ConsumableBoostTerms`) because the table is `modules/dating`'s.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SpotlightMultiplier1789008930000 implements MigrationInterface {
  name = 'SpotlightMultiplier1789008930000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE dating_spotlights
        ADD COLUMN multiplier numeric,
        ADD CONSTRAINT dating_spotlights_multiplier_check
          CHECK (multiplier IS NULL OR (multiplier > 1 AND multiplier <= 100))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE dating_spotlights
        DROP CONSTRAINT dating_spotlights_multiplier_check,
        DROP COLUMN multiplier
    `);
  }
}
