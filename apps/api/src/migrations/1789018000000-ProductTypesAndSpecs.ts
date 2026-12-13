/**
 * TASK-292 (`BIZ-12` A, `BIZ-3`; PDD §8.15, PRD §12 q1500): product types and
 * their specifications.
 *
 * - `product_types` — Lazada's product leaves (Canned Fish & Seafood, Dresses,
 *   Smartphones…), goods or a service, with the variant axes offered first
 *   (`suggested_axes`, read by TASK-294).
 * - `product_type_categories` — the product categories a type is offered under;
 *   a root covers its kinds. Cascades both ways: a link means nothing without
 *   either end.
 * - `product_spec_fields` — a type's fields, `UNIQUE (product_type_id, key)`.
 * - `product_spec_values` — a product's answers, `PK (product_id, field_id)`,
 *   erased with the product (`ON DELETE CASCADE`), so whatever removes a product
 *   removes its answers.
 * - `products.product_type_id` — nullable, `ON DELETE SET NULL`: removing a type
 *   leaves its products with today's nine fields.
 *
 * The seed (`insertProductTypeDefaults`) is applied here and again by
 * `pnpm db:seed`, `ON CONFLICT DO NOTHING` both times.
 *
 * **Backward-compatible.** New tables and one nullable column the release before
 * neither reads nor writes (`ProductRow` does not map it), so a `helm rollback`
 * runs against this schema unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PRODUCT_SPEC_INPUTS, PRODUCT_TYPE_KINDS, PRODUCT_TYPE_STATUSES } from '@jeiger/contracts';

import { insertProductTypeDefaults } from '../modules/business/products/seed/product-type-defaults.js';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ProductTypesAndSpecs1789018000000 implements MigrationInterface {
  name = 'ProductTypesAndSpecs1789018000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE product_types (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        key             text        NOT NULL,
        label           text        NOT NULL,
        path            text,
        kind            text        NOT NULL DEFAULT 'goods',
        suggested_axes  text[]      NOT NULL DEFAULT '{}'::text[],
        status          text        NOT NULL DEFAULT 'active',
        position        integer     NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_types_key_key UNIQUE (key),
        CONSTRAINT product_types_kind_check CHECK (kind IN (${list(PRODUCT_TYPE_KINDS)})),
        CONSTRAINT product_types_status_check CHECK (status IN (${list(PRODUCT_TYPE_STATUSES)})),
        CONSTRAINT product_types_axes_check CHECK (cardinality(suggested_axes) <= 2)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE product_type_categories (
        product_type_id uuid NOT NULL,
        category_id     uuid NOT NULL,
        PRIMARY KEY (product_type_id, category_id),
        CONSTRAINT product_type_categories_type_fkey FOREIGN KEY (product_type_id)
          REFERENCES product_types (id) ON DELETE CASCADE,
        CONSTRAINT product_type_categories_category_fkey FOREIGN KEY (category_id)
          REFERENCES categories (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX product_type_categories_category_idx ON product_type_categories (category_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE product_spec_fields (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        product_type_id uuid        NOT NULL,
        key             text        NOT NULL,
        label           text        NOT NULL,
        input           text        NOT NULL,
        units           text[]      NOT NULL DEFAULT '{}'::text[],
        options         jsonb       NOT NULL DEFAULT '[]'::jsonb,
        allow_custom    boolean     NOT NULL DEFAULT false,
        required        boolean     NOT NULL DEFAULT false,
        position        integer     NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_spec_fields_type_key_key UNIQUE (product_type_id, key),
        CONSTRAINT product_spec_fields_input_check CHECK (input IN (${list(PRODUCT_SPEC_INPUTS)})),
        CONSTRAINT product_spec_fields_units_check
          CHECK (input <> 'quantity' OR cardinality(units) > 0),
        CONSTRAINT product_spec_fields_options_check CHECK (jsonb_typeof(options) = 'array'),
        CONSTRAINT product_spec_fields_type_fkey FOREIGN KEY (product_type_id)
          REFERENCES product_types (id) ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE TABLE product_spec_values (
        product_id  uuid        NOT NULL,
        field_id    uuid        NOT NULL,
        value_json  jsonb       NOT NULL,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (product_id, field_id),
        CONSTRAINT product_spec_values_product_fkey FOREIGN KEY (product_id)
          REFERENCES products (id) ON DELETE CASCADE,
        CONSTRAINT product_spec_values_field_fkey FOREIGN KEY (field_id)
          REFERENCES product_spec_fields (id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX product_spec_values_field_idx ON product_spec_values (field_id)`,
    );

    await queryRunner.query(`ALTER TABLE products ADD COLUMN product_type_id uuid`);
    await queryRunner.query(
      `ALTER TABLE products ADD CONSTRAINT products_product_type_fkey FOREIGN KEY (product_type_id)
         REFERENCES product_types (id) ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX products_product_type_idx ON products (product_type_id)
         WHERE product_type_id IS NOT NULL`,
    );

    await insertProductTypeDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS products_product_type_idx`);
    await queryRunner.query(
      `ALTER TABLE products DROP CONSTRAINT IF EXISTS products_product_type_fkey`,
    );
    await queryRunner.query(`ALTER TABLE products DROP COLUMN IF EXISTS product_type_id`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_spec_values`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_spec_fields`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_type_categories`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_types`);
  }
}
