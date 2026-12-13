/**
 * TASK-294 (`BIZ-12` C; PDD §8.15 C, PRD §12 q1500): the seeded product types'
 * `suggested_axes` renamed to the pickers Lazada's PH pages show (research note
 * `docs/research/product-details-by-category.md` §6) — "Color Family" × "Size"
 * on a dress, "Color Family" × "Storage Capacity" on a phone, "Tire Size" on a
 * tire, "Variant" on hair care — plus "Size" on fresh meat and prepared food
 * (a half or a whole lechon, a tray for 10 or 20).
 *
 * TASK-292's migration is not edited: a database it already seeded is moved
 * here, and only where a type still holds the value that seed wrote, so an
 * administrator's own axes stay. `insertProductTypeDefaults` carries the new
 * values for a database seeded from now on.
 *
 * **Backward-compatible.** The previous release reads `suggested_axes` as a
 * list of words and nothing more.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

/** `[key, as TASK-292 seeded it, as TASK-294 seeds it]`. */
const AXES: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ['dresses', ['Color', 'Size'], ['Color Family', 'Size']],
  ['smartphones', ['Color', 'Storage'], ['Color Family', 'Storage Capacity']],
  ['passenger_car_tires', ['Tire size'], ['Tire Size']],
  ['hair_care', [], ['Variant']],
  ['fresh_meat', [], ['Size']],
  ['prepared_food', [], ['Size']],
];

export class ProductTypeVariantAxes1789018210000 implements MigrationInterface {
  name = 'ProductTypeVariantAxes1789018210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const [key, before, after] of AXES) {
      // oxlint-disable-next-line no-await-in-loop -- six rows, in order
      await queryRunner.query(
        `UPDATE product_types SET suggested_axes = $3::text[]
          WHERE key = $1 AND suggested_axes = $2::text[]`,
        [key, before, after],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key, before, after] of AXES) {
      // oxlint-disable-next-line no-await-in-loop -- six rows, in order
      await queryRunner.query(
        `UPDATE product_types SET suggested_axes = $2::text[]
          WHERE key = $1 AND suggested_axes = $3::text[]`,
        [key, before, after],
      );
    }
  }
}
