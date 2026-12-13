/**
 * TASK-294 (`BIZ-12` C; PDD §8.15 C, PRD §12 q1500): a gift names the
 * combination it was bought as.
 *
 * - `gifts.variant_id` — the `product_variants` row the price was read from.
 *   No foreign key, as `gifts.product_id` has none: the gift belongs to
 *   commerce and the row to the business module, and a combination is archived
 *   rather than deleted anyway.
 * - `gifts.variant_label` — "Navy / M", copied at sale like `product_name`, so
 *   the receipt and the redeeming business read what was sold even after the
 *   axes are renamed. Set together with `variant_id` or not at all.
 *
 * Its own file, beside the gifts table rather than the products one, so a suite
 * that hand-lists the gift migrations need not apply the product ones.
 *
 * **Backward-compatible.** Two nullable columns the previous release neither
 * reads nor writes (`GiftRow` does not map them; `GiftStore` writes them by
 * name).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GiftVariant1789018220000 implements MigrationInterface {
  name = 'GiftVariant1789018220000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE gifts
        ADD COLUMN variant_id    uuid,
        ADD COLUMN variant_label text,
        ADD CONSTRAINT gifts_variant_check
          CHECK ((variant_id IS NULL) = (variant_label IS NULL))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE gifts
        DROP CONSTRAINT IF EXISTS gifts_variant_check,
        DROP COLUMN IF EXISTS variant_label,
        DROP COLUMN IF EXISTS variant_id
    `);
  }
}
