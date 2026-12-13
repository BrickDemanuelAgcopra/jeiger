/**
 * TASK-294 (`BIZ-12` C; PDD §8.15 C, PRD §12 q1500): a product's variant axes
 * and its combinations.
 *
 * - `products.variant_axes jsonb` — at most two axes, each `{ name, options:
 *   [{ value, imageId }] }`; the shape is `ProductVariantAxesSchema`'s, and the
 *   database holds the count (`jsonb_array_length ≤ 2`) and the array type.
 * - `product_variants` — one row per combination: `options text[]` (one value
 *   per axis, in axis order, UNIQUE per product), its own SKU, price (integer
 *   minor units, ≥ 0), stock status (the products catalogue, `STOCK_STATUSES`),
 *   photo and position, and `status` active | archived (`PRODUCT_VARIANT_STATUSES`).
 *   A combination an edit removes is archived, never deleted, so the gift
 *   that names it keeps a row to point at; the rows go with the product
 *   (`ON DELETE CASCADE`).
 *
 * **Backward-compatible.** A nullable-by-default column the release before
 * neither reads nor writes (`ProductRow` does not map it; `ProductVariantStore`
 * reads it by name) and a new table, so a `helm rollback` runs against this
 * schema unchanged — the previous release simply sees a product's synced
 * `price_minor` and `stock_status`.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PRODUCT_VARIANT_STATUSES, STOCK_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ProductVariants1789018200000 implements MigrationInterface {
  name = 'ProductVariants1789018200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        ADD COLUMN variant_axes jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD CONSTRAINT products_variant_axes_check CHECK (
          jsonb_typeof(variant_axes) = 'array' AND jsonb_array_length(variant_axes) <= 2
        )
    `);
    await queryRunner.query(`
      CREATE TABLE product_variants (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id   uuid        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        options      text[]      NOT NULL,
        sku          text,
        price_minor  bigint,
        stock_status text        NOT NULL DEFAULT 'in_stock',
        image_id     uuid,
        position     int         NOT NULL DEFAULT 0,
        status       text        NOT NULL DEFAULT 'active',
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_variants_options_unique UNIQUE (product_id, options),
        CONSTRAINT product_variants_options_check
          CHECK (cardinality(options) BETWEEN 1 AND 2),
        CONSTRAINT product_variants_price_check CHECK (price_minor >= 0),
        CONSTRAINT product_variants_sku_check CHECK (char_length(sku) <= 64),
        CONSTRAINT product_variants_stock_status_check
          CHECK (stock_status IN (${list(STOCK_STATUSES)})),
        CONSTRAINT product_variants_status_check
          CHECK (status IN (${list(PRODUCT_VARIANT_STATUSES)}))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX product_variants_product_idx ON product_variants (product_id, position)
    `);
    await queryRunner.query(`
      COMMENT ON TABLE product_variants IS
        'TASK-294 · BIZ-12 C: one row per combination of products.variant_axes; archived, never deleted, while a gift may name it.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS product_variants`);
    await queryRunner.query(`
      ALTER TABLE products
        DROP CONSTRAINT IF EXISTS products_variant_axes_check,
        DROP COLUMN IF EXISTS variant_axes
    `);
  }
}
