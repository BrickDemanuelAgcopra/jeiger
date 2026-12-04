/**
 * A **Drinks** kind under Food & Drink, in the product and business trees —
 * TASK-257b (`TAX-1`, `BIZ-3`).
 *
 * TASK-257b files a product on the most specific category, as Amazon, Etsy,
 * Google Merchant Center and Shopify ask their sellers to, because a root's
 * "See all" page draws one section per kind and a product on the root itself
 * is on none. Food & Drink had Bakeries, Restaurants and Desserts, so a drink
 * (the Horchata that showed the gap on prod) had nowhere specific to go.
 * Google's and Shopify's product taxonomies both split beverages from food at
 * their first level, so this is the kind the tree was missing.
 *
 * Only where the Food & Drink root exists (the launch catalogue creates it;
 * `LAUNCH_CATEGORIES` now names Drinks, so a fresh seed gets it from there).
 * Position 100: after the three kinds the catalogue made.
 *
 * **Backward-compatible.** Two rows; the release before draws them as one more
 * kind. Idempotent: `ON CONFLICT DO NOTHING` on `(kind, parent_id, slug)`.
 * `down` removes them only while nothing is filed under them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

const ROOT = 'food-drink';
const SLUG = 'drinks';
const NAME = 'Drinks';
const POSITION = 100;

export class FoodDrinkDrinksKind1789016800000 implements MigrationInterface {
  name = 'FoodDrinkDrinksKind1789016800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO categories (kind, parent_id, name, slug, status, position)
       SELECT root.kind, root.id, $1, $2, 'active', $3
         FROM categories root
        WHERE root.parent_id IS NULL AND root.slug = $4
          AND root.kind IN ('product', 'business')
       ON CONFLICT DO NOTHING`,
      [NAME, SLUG, POSITION, ROOT],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM categories c
        USING categories root
        WHERE c.parent_id = root.id AND root.parent_id IS NULL AND root.slug = $1
          AND c.slug = $2
          AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM business_categories bc WHERE bc.category_id = c.id)`,
      [ROOT, SLUG],
    );
  }
}
