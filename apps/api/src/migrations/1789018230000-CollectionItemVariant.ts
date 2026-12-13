/**
 * TASK-294 (`BIZ-12` C; PDD §8.15 C, PRD §12 q1500): a Wishlist entry names the
 * combination wished for.
 *
 * - `collection_items.variant_id` — the `product_variants` row ("Navy / M"); no
 *   foreign key, as `entity_id` has none (the row belongs to the business
 *   module, and a combination is archived rather than deleted anyway).
 * - `collection_items.variant_label` — its label copied when wished, so a list
 *   reads what was wished even after the axes are renamed. Set with
 *   `variant_id` or not at all; null for a product without variants and for
 *   every row wished before this release.
 *
 * Its own file, beside the collections table, so a suite that hand-lists the
 * collection migrations takes it alone.
 *
 * **Backward-compatible.** Two nullable columns the previous release neither
 * reads nor writes (`CollectionItemRow` does not map them; `CollectionStore`
 * reads and writes them by name).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CollectionItemVariant1789018230000 implements MigrationInterface {
  name = 'CollectionItemVariant1789018230000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE collection_items
        ADD COLUMN variant_id    uuid,
        ADD COLUMN variant_label text,
        ADD CONSTRAINT collection_items_variant_check
          CHECK ((variant_id IS NULL) = (variant_label IS NULL))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE collection_items
        DROP CONSTRAINT IF EXISTS collection_items_variant_check,
        DROP COLUMN IF EXISTS variant_label,
        DROP COLUMN IF EXISTS variant_id
    `);
  }
}
