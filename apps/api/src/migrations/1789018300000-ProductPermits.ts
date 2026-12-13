/**
 * TASK-295 (`BIZ-12` D; PDD §8.15 D, PRD §12 q1500): permits patterned on
 * Shopee PH's `certification_info` (research §7).
 *
 * - `product_type_permits` — the kinds a product type lists and whether
 *   publishing needs each (`required`). Cascades with the type.
 * - `business_permits` — a seller permit (FDA LTO, Mayor's permit), filed once
 *   per business; erased with it.
 * - `product_permits` — a product certification (FDA CPR / CPN, NMIS, DTI
 *   PS/ICC, NTC), filed per product; erased with it.
 *
 * A permit is a number, an expiry date (`date`, valid through that day) and one
 * to five proof files — private `permit` media owned by the business. Review is
 * `reviewing → approved | rejected`, and the business may withdraw one
 * (`cancelled`). `filed_by` and `reviewed_by` are set null when the account
 * goes, so an erasure leaves the business's permit without the person.
 *
 * The seed (`insertProductTypePermitDefaults`) is applied here and again by
 * `pnpm db:seed`, `ON CONFLICT DO NOTHING` both times.
 *
 * **Backward-compatible.** New tables the release before neither reads nor
 * writes, so a `helm rollback` runs against this schema unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PERMIT_KINDS, PERMIT_STATUSES } from '@jeiger/contracts';

import { insertProductTypePermitDefaults } from '../modules/business/products/seed/product-type-permit-defaults.js';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class ProductPermits1789018300000 implements MigrationInterface {
  name = 'ProductPermits1789018300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE product_type_permits (
        product_type_id uuid    NOT NULL,
        permit_kind     text    NOT NULL,
        required        boolean NOT NULL DEFAULT true,
        PRIMARY KEY (product_type_id, permit_kind),
        CONSTRAINT product_type_permits_kind_check CHECK (permit_kind IN (${list(PERMIT_KINDS)})),
        CONSTRAINT product_type_permits_type_fkey FOREIGN KEY (product_type_id)
          REFERENCES product_types (id) ON DELETE CASCADE
      )
    `);

    // Two tables of one shape, written out so `check-catalogues.test.ts` watches
    // each CHECK (it reads only the literal `CONSTRAINT name CHECK (col IN (...))`).
    await queryRunner.query(`
      CREATE TABLE business_permits (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id     uuid        NOT NULL,
        permit_kind     text        NOT NULL,
        number          text        NOT NULL,
        expires_on      date        NOT NULL,
        proof_media_ids uuid[]      NOT NULL,
        status          text        NOT NULL DEFAULT 'reviewing',
        note            text,
        filed_by        uuid,
        reviewed_by     uuid,
        reviewed_at     timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT business_permits_kind_check CHECK (permit_kind IN (${list(PERMIT_KINDS)})),
        CONSTRAINT business_permits_status_check CHECK (status IN (${list(PERMIT_STATUSES)})),
        CONSTRAINT business_permits_number_check CHECK (length(btrim(number)) BETWEEN 1 AND 64),
        CONSTRAINT business_permits_proofs_check CHECK (cardinality(proof_media_ids) BETWEEN 1 AND 5),
        CONSTRAINT business_permits_reviewed_check
          CHECK (status NOT IN ('approved', 'rejected') OR reviewed_at IS NOT NULL),
        CONSTRAINT business_permits_subject_fkey FOREIGN KEY (business_id)
          REFERENCES businesses (id) ON DELETE CASCADE,
        CONSTRAINT business_permits_filed_by_fkey FOREIGN KEY (filed_by)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT business_permits_reviewed_by_fkey FOREIGN KEY (reviewed_by)
          REFERENCES users (id) ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX business_permits_subject_idx ON business_permits (business_id, permit_kind)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_permits_queue_idx ON business_permits (status, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX business_permits_expiry_idx ON business_permits (expires_on) WHERE status = 'approved'`,
    );

    await queryRunner.query(`
      CREATE TABLE product_permits (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id      uuid        NOT NULL,
        permit_kind     text        NOT NULL,
        number          text        NOT NULL,
        expires_on      date        NOT NULL,
        proof_media_ids uuid[]      NOT NULL,
        status          text        NOT NULL DEFAULT 'reviewing',
        note            text,
        filed_by        uuid,
        reviewed_by     uuid,
        reviewed_at     timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT product_permits_kind_check CHECK (permit_kind IN (${list(PERMIT_KINDS)})),
        CONSTRAINT product_permits_status_check CHECK (status IN (${list(PERMIT_STATUSES)})),
        CONSTRAINT product_permits_number_check CHECK (length(btrim(number)) BETWEEN 1 AND 64),
        CONSTRAINT product_permits_proofs_check CHECK (cardinality(proof_media_ids) BETWEEN 1 AND 5),
        CONSTRAINT product_permits_reviewed_check
          CHECK (status NOT IN ('approved', 'rejected') OR reviewed_at IS NOT NULL),
        CONSTRAINT product_permits_subject_fkey FOREIGN KEY (product_id)
          REFERENCES products (id) ON DELETE CASCADE,
        CONSTRAINT product_permits_filed_by_fkey FOREIGN KEY (filed_by)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT product_permits_reviewed_by_fkey FOREIGN KEY (reviewed_by)
          REFERENCES users (id) ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX product_permits_subject_idx ON product_permits (product_id, permit_kind)`,
    );
    await queryRunner.query(
      `CREATE INDEX product_permits_queue_idx ON product_permits (status, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX product_permits_expiry_idx ON product_permits (expires_on) WHERE status = 'approved'`,
    );

    await insertProductTypePermitDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS product_permits`);
    await queryRunner.query(`DROP TABLE IF EXISTS business_permits`);
    await queryRunner.query(`DROP TABLE IF EXISTS product_type_permits`);
  }
}
