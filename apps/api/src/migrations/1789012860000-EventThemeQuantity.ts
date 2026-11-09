/**
 * TASK-230 · `CS-3`, `EVT-5` · PRD §12 q1343.
 *
 * `event_themes.quantity`: how many of a Theme product the event needs. PDD
 * §8.3's estimate is `venue_pricing(event) + Σ product.price × qty`, and q238
 * held `qty` at 1 until the owner asked for it to be set per product
 * (2026-11-08).
 *
 * **Additive with a default of 1**, so every existing Theme keeps the total it
 * had and the release before this one (which writes rows without the column)
 * runs unchanged against it: `helm rollback` runs no migration (CLAUDE.md,
 * ADR-046). The CHECK holds the contract's bounds (`THEME_QUANTITY_MAX`).
 *
 * `down` drops the column: every estimate then counts each product once again.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EventThemeQuantity1789012860000 implements MigrationInterface {
  name = 'EventThemeQuantity1789012860000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_themes
        ADD COLUMN quantity smallint NOT NULL DEFAULT 1,
        ADD CONSTRAINT event_themes_quantity_check CHECK (quantity BETWEEN 1 AND 999)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_themes
        DROP CONSTRAINT event_themes_quantity_check,
        DROP COLUMN quantity
    `);
  }
}
