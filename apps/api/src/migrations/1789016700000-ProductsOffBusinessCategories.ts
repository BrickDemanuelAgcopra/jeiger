/**
 * Products filed under a **business** category move to the product category of
 * the same slug — TASK-257 (`BIZ-3`, `TAX-1`).
 *
 * Until TASK-257 the dashboard's product editor offered the business tree, so
 * every product saved there carries a business-kind `category_id`. The home
 * page's category bands and `?category=` pages read the product tree, which has
 * the same names and slugs, so those products were on no band at all. The API
 * now refuses a business category on a product; this moves the rows already
 * written.
 *
 * A product moves only when **exactly one** active product category carries
 * the business category's slug. Anything else (no twin, or two under different
 * parents) is left as it is: a guess would file a product somewhere its owner
 * never chose, while leaving it keeps today's behaviour until the owner picks a
 * category in the editor, which now offers the right tree.
 *
 * **Backward-compatible.** Data only; the release before reads and writes a
 * product-kind id like any other. `down` is a no-op: which rows were moved is
 * not recorded, and moving them back would put them off the bands again.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductsOffBusinessCategories1789016700000 implements MigrationInterface {
  name = 'ProductsOffBusinessCategories1789016700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `WITH twins AS (
         SELECT bc.id AS business_category_id, min(pc.id::text)::uuid AS product_category_id
           FROM categories bc
           JOIN categories pc
             ON pc.slug = bc.slug AND pc.kind = 'product' AND pc.status = 'active'
          WHERE bc.kind = 'business'
          GROUP BY bc.id
         HAVING count(*) = 1
       )
       UPDATE products p
          SET category_id = twins.product_category_id,
              updated_at = now()
         FROM twins
        WHERE p.category_id = twins.business_category_id`,
    );
  }

  async down(): Promise<void> {
    // Nothing to undo; see the header.
  }
}
