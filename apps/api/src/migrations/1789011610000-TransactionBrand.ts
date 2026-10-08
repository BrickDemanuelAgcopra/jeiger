/**
 * The brand a money movement went through — P107 · TASK-107b (`MON-4`; feature
 * map §39 "cross-brand reporting"; ADR-170 §4–§5).
 *
 * **`transactions.brand_id`** — `NULL` is the core. It joins the attribution
 * that `transactions_money_immutable` already freezes (P92a): a report whose
 * brand split could be rewritten after the fact is not a record of anything.
 * No foreign key onto `brands` (see `AccountHomeBrand`), and an index for the
 * operator's window read.
 *
 * Backward-compatible with the release before it: a nullable column, a partial
 * index, and a stricter trigger that no earlier code path trips (nothing wrote
 * the column before this release).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

const TRIGGER_MESSAGE =
  'transactions is an append-only ledger; only status, refunded_amount, provider_ref, metadata ' +
  'and the payer/payee pointers (AUTH-6 erasure) may change';

/** `transactions_money_immutable` as P92a wrote it, with or without `brand_id` frozen too. */
async function writeImmutability(queryRunner: QueryRunner, brand: boolean): Promise<void> {
  const frozenBrand = brand
    ? `
        OR NEW.brand_id          IS DISTINCT FROM OLD.brand_id`
    : '';
  await queryRunner.query(`
    CREATE OR REPLACE FUNCTION transactions_money_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.type              IS DISTINCT FROM OLD.type
      OR NEW.amount            IS DISTINCT FROM OLD.amount
      OR NEW.fee_amount        IS DISTINCT FROM OLD.fee_amount
      OR NEW.tax_amount        IS DISTINCT FROM OLD.tax_amount
      OR NEW.currency          IS DISTINCT FROM OLD.currency
      OR NEW.stream            IS DISTINCT FROM OLD.stream
      OR NEW.surface           IS DISTINCT FROM OLD.surface
      OR NEW.provider          IS DISTINCT FROM OLD.provider
      OR NEW.parent_transaction_id IS DISTINCT FROM OLD.parent_transaction_id
      OR NEW.created_at        IS DISTINCT FROM OLD.created_at
        OR NEW.region            IS DISTINCT FROM OLD.region
        OR NEW.plan_id           IS DISTINCT FROM OLD.plan_id
        OR NEW.partner_id        IS DISTINCT FROM OLD.partner_id
        OR NEW.fee_schedule_id   IS DISTINCT FROM OLD.fee_schedule_id${frozenBrand} THEN
        RAISE EXCEPTION '${TRIGGER_MESSAGE}'
          USING ERRCODE = '0A000';
      END IF;
      RETURN NEW;
    END;
    $$
  `);
}

export class TransactionBrand1789011610000 implements MigrationInterface {
  name = 'TransactionBrand1789011610000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE transactions ADD COLUMN brand_id uuid`);
    await queryRunner.query(`
      COMMENT ON COLUMN transactions.brand_id IS
        'TASK-107b: the white-label brand the movement went through; NULL = the core. Written once (ADR-170).'
    `);
    // The operator's report reads one brand's window; the finance split groups by it.
    await queryRunner.query(`
      CREATE INDEX transactions_brand_created ON transactions (brand_id, created_at)
        WHERE brand_id IS NOT NULL
    `);
    await writeImmutability(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await writeImmutability(queryRunner, false);
    await queryRunner.query(`DROP INDEX IF EXISTS transactions_brand_created`);
    await queryRunner.query(`ALTER TABLE transactions DROP COLUMN IF EXISTS brand_id`);
  }
}
