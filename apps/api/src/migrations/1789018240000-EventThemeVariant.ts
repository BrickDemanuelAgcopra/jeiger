/**
 * TASK-294 (`BIZ-12` C; PDD §8.15 C, PRD §12 q1500): an event made from a
 * product sold in variants is made from **one** of them.
 *
 * - `event_drafts.from_variant_id` / `from_variant_label` — the combination the
 *   Create Event press named, beside `from_product_id`.
 * - `event_themes.variant_id` / `variant_label` — the same on the Theme row the
 *   draft becomes, which the cost estimate prices (the combination's own price,
 *   not the product's "from" price).
 *
 * No foreign key (a combination is the business module's row, archived rather
 * than deleted); each pair is set together or not at all.
 *
 * **Backward-compatible.** Nullable columns the previous release neither reads
 * nor writes (`EventDraftRow` and `EventThemeRow` do not map them; the event
 * store reads and writes them by name). `replaceThemes` deletes and re-inserts
 * the Theme, so a previous release editing a Theme drops a variant to "the
 * product", which prices at its "from" price — the reading before this release.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EventThemeVariant1789018240000 implements MigrationInterface {
  name = 'EventThemeVariant1789018240000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_drafts
        ADD COLUMN from_variant_id    uuid,
        ADD COLUMN from_variant_label text,
        ADD CONSTRAINT event_drafts_from_variant_check
          CHECK ((from_variant_id IS NULL) = (from_variant_label IS NULL))
    `);
    await queryRunner.query(`
      ALTER TABLE event_themes
        ADD COLUMN variant_id    uuid,
        ADD COLUMN variant_label text,
        ADD CONSTRAINT event_themes_variant_check
          CHECK ((variant_id IS NULL) = (variant_label IS NULL))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_themes
        DROP CONSTRAINT IF EXISTS event_themes_variant_check,
        DROP COLUMN IF EXISTS variant_label,
        DROP COLUMN IF EXISTS variant_id
    `);
    await queryRunner.query(`
      ALTER TABLE event_drafts
        DROP CONSTRAINT IF EXISTS event_drafts_from_variant_check,
        DROP COLUMN IF EXISTS from_variant_label,
        DROP COLUMN IF EXISTS from_variant_id
    `);
  }
}
