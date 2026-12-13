/**
 * TASK-296 (`BIZ-12` E; PDD §8.15 E, PRD §12 q1500): a service's duration and
 * price type — Reserve with Google's duration (EXACT / RANGE) and price
 * interpretation (fixed, starts at, range), on the product row.
 *
 * - `duration_minutes` is 5..1440 and `duration_max_minutes`, when set, is at
 *   least it (and needs it).
 * - `price_type` is one of `PRODUCT_PRICE_TYPES` (the watched `${list(X)}` form)
 *   and goes with a duration: the terms are set together or not at all.
 * - `price_max_minor` is set exactly when the type is `range`, never negative.
 *   "At or above the price" is `validateServiceTerms`'s, not a CHECK: the price
 *   is also moved by a variant recompute, which must not be refused here.
 *
 * **Backward-compatible.** Four nullable columns the release before neither
 * reads nor writes (`ProductRow` does not map them; `ProductTypeStore` reads
 * them by name), so a `helm rollback` runs against this schema unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PRODUCT_PRICE_TYPES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ProductServiceTerms1789018400000 implements MigrationInterface {
  name = 'ProductServiceTerms1789018400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        ADD COLUMN duration_minutes     int,
        ADD COLUMN duration_max_minutes int,
        ADD COLUMN price_type           text,
        ADD COLUMN price_max_minor      bigint,
        ADD CONSTRAINT products_price_type_check
          CHECK (price_type IN (${list(PRODUCT_PRICE_TYPES)})),
        ADD CONSTRAINT products_duration_check CHECK (
          duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 1440
        ),
        ADD CONSTRAINT products_duration_max_check CHECK (
          duration_max_minutes IS NULL
          OR (duration_minutes IS NOT NULL
              AND duration_max_minutes BETWEEN duration_minutes AND 1440)
        ),
        ADD CONSTRAINT products_service_terms_check CHECK (
          (duration_minutes IS NULL) = (price_type IS NULL)
        ),
        ADD CONSTRAINT products_price_max_check CHECK (
          (price_type = 'range') = (price_max_minor IS NOT NULL)
          AND (price_max_minor IS NULL OR price_max_minor >= 0)
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        DROP CONSTRAINT IF EXISTS products_price_max_check,
        DROP CONSTRAINT IF EXISTS products_service_terms_check,
        DROP CONSTRAINT IF EXISTS products_duration_max_check,
        DROP CONSTRAINT IF EXISTS products_duration_check,
        DROP CONSTRAINT IF EXISTS products_price_type_check,
        DROP COLUMN IF EXISTS price_max_minor,
        DROP COLUMN IF EXISTS price_type,
        DROP COLUMN IF EXISTS duration_max_minutes,
        DROP COLUMN IF EXISTS duration_minutes
    `);
  }
}
