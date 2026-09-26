/**
 * Revenue attribution on the ledger (P92a · TASK-092a; `MON-2`, `MON-5`; ADR-121).
 *
 * Three changes, each for one of P92's attribution dimensions:
 *
 * 1. **`transactions.partner_id`** — the fifth dimension P92 names. Copied from
 *    the `fee_schedule` row that priced the movement; no foreign key, for
 *    `fee_schedule.partner_id`'s reason (there is no partner registry until
 *    `MON-4`).
 * 2. **`billing_subscriptions.region`** — the country a web subscription was
 *    priced and sold for. A renewal invoice arrives from Stripe with nobody on a
 *    screen, so without it every renewal was a sale with no region.
 *    `billing_profiles.country` is the fallback for a row created before this
 *    column existed.
 * 3. **Attribution is written once.** `transactions_money_immutable` already
 *    froze the money and `stream`/`surface`; `region`, `plan_id`, `partner_id`
 *    and `fee_schedule_id` join it. A revenue report whose split could be
 *    rewritten after the fact is not a record of anything. `payer_id` and
 *    `payee_id` stay movable — `AUTH-6` erasure detaches them.
 *
 * Backward-compatible with the release before it: two nullable columns and a
 * stricter trigger that no earlier code path trips (nothing updated these four
 * columns — grep `UPDATE transactions`).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

const TRIGGER_MESSAGE =
  'transactions is an append-only ledger; only status, refunded_amount, provider_ref, metadata ' +
  'and the payer/payee pointers (AUTH-6 erasure) may change';

async function writeImmutability(queryRunner: QueryRunner, attribution: boolean): Promise<void> {
  const frozenAttribution = attribution
    ? `
        OR NEW.region            IS DISTINCT FROM OLD.region
        OR NEW.plan_id           IS DISTINCT FROM OLD.plan_id
        OR NEW.partner_id        IS DISTINCT FROM OLD.partner_id
        OR NEW.fee_schedule_id   IS DISTINCT FROM OLD.fee_schedule_id`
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
      OR NEW.created_at        IS DISTINCT FROM OLD.created_at${frozenAttribution} THEN
        RAISE EXCEPTION '${TRIGGER_MESSAGE}'
          USING ERRCODE = '0A000';
      END IF;
      RETURN NEW;
    END;
    $$
  `);
}

export class TransactionAttribution1789008500000 implements MigrationInterface {
  name = 'TransactionAttribution1789008500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE transactions ADD COLUMN partner_id uuid`);
    await queryRunner.query(`
      COMMENT ON COLUMN transactions.partner_id IS
        'P92a: the partner the cited fee_schedule row is keyed on; NULL = no partner. No FK: no partner registry until MON-4.'
    `);
    await queryRunner.query(`
      ALTER TABLE billing_subscriptions
        ADD COLUMN region char(2) CHECK (region IS NULL OR region ~ '^[A-Z]{2}$')
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN billing_subscriptions.region IS
        'P92a: the country the subscription was priced and sold for; attributes its renewals (MON-5).'
    `);
    await writeImmutability(queryRunner, true);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await writeImmutability(queryRunner, false);
    await queryRunner.query(`ALTER TABLE billing_subscriptions DROP COLUMN region`);
    await queryRunner.query(`ALTER TABLE transactions DROP COLUMN partner_id`);
  }
}
