/**
 * TASK-293 (`BIZ-12` B; PDD §8.15 B, PRD §12 q1500): a product's unit price
 * inputs — how much one item holds (`unit_measure_*`) and the amount its price
 * is quoted per (`unit_base_*`), Google's `unit_pricing_measure` and
 * `unit_pricing_base_measure`. The unit price itself is computed, never stored.
 *
 * - All four columns are set together or not at all, and each value is > 0.
 * - Each unit is one of `PRODUCT_UNITS` (the watched `${list(X)}` form).
 * - The two units are of one family (mass, volume or count), built from
 *   `productUnitsOf` so the database and `unitFamiliesMatch` agree.
 *
 * **Backward-compatible.** Four nullable columns the release before neither
 * reads nor writes (`ProductRow` does not map them; `ProductTypeStore` reads
 * them by name), so a `helm rollback` runs against this schema unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PRODUCT_UNIT_FAMILIES, PRODUCT_UNITS, productUnitsOf } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** `(m IN (mass units) AND b IN (mass units)) OR …` for every family. */
const sameFamily = PRODUCT_UNIT_FAMILIES.map(
  (family) =>
    `(unit_measure_unit IN (${list(productUnitsOf(family))}) ` +
    `AND unit_base_unit IN (${list(productUnitsOf(family))}))`,
).join(' OR ');

export class ProductUnitPricing1789018100000 implements MigrationInterface {
  name = 'ProductUnitPricing1789018100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        ADD COLUMN unit_measure_value numeric,
        ADD COLUMN unit_measure_unit  text,
        ADD COLUMN unit_base_value    numeric,
        ADD COLUMN unit_base_unit     text,
        ADD CONSTRAINT products_unit_measure_unit_check
          CHECK (unit_measure_unit IN (${list(PRODUCT_UNITS)})),
        ADD CONSTRAINT products_unit_base_unit_check
          CHECK (unit_base_unit IN (${list(PRODUCT_UNITS)})),
        ADD CONSTRAINT products_unit_pricing_check CHECK (
          (unit_measure_value IS NULL AND unit_measure_unit IS NULL
             AND unit_base_value IS NULL AND unit_base_unit IS NULL)
          OR (unit_measure_value > 0 AND unit_base_value > 0
             AND unit_measure_unit IS NOT NULL AND unit_base_unit IS NOT NULL
             AND (${sameFamily}))
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        DROP CONSTRAINT IF EXISTS products_unit_pricing_check,
        DROP CONSTRAINT IF EXISTS products_unit_base_unit_check,
        DROP CONSTRAINT IF EXISTS products_unit_measure_unit_check,
        DROP COLUMN IF EXISTS unit_base_unit,
        DROP COLUMN IF EXISTS unit_base_value,
        DROP COLUMN IF EXISTS unit_measure_unit,
        DROP COLUMN IF EXISTS unit_measure_value
    `);
  }
}
