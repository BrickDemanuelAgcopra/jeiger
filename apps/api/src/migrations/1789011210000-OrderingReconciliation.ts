/**
 * Reconciling provider-reported ordering claims — TASK-106i (`MON-3`, `RST-3`;
 * PRD §12 q882; ADR-167).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `restaurant_ordering_statements` | one statement an ordering provider sent, as finance recorded it |
 * | `restaurant_ordering_statement_lines` | what one line of it said, and what it did (append-only) |
 *
 * `restaurant_orders` gains `reconciliation` (`unreconciled` → `settled` |
 * `rejected`, never back) and the instant it was decided.
 *
 * ## What the database holds
 *
 * 1. **One statement per provider reference** — a statement recorded twice is
 *    refused, not applied twice.
 * 2. **A claim is settled once**: at most one deciding line (`settled` or
 *    `rejected`) per order, by a partial unique index; and a decided order
 *    never changes its decision (`restaurant_orders_reconciliation_guard`).
 * 3. Lines are append-only by trigger.
 *
 * `partner_id` is the integration partner's id in `monetization` — another
 * module's row, so no foreign key (the P43 position).
 *
 * Reversible: `down` forgets the statements, while the `order` transactions
 * they moved keep their `succeeded`/`failed` status in the ledger.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ORDERING_RECONCILIATIONS,
  ORDERING_STATEMENT_OUTCOMES,
  ORDERING_STATEMENT_VERDICTS,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class OrderingReconciliation1789011210000 implements MigrationInterface {
  name = 'OrderingReconciliation1789011210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE restaurant_orders
        ADD COLUMN reconciliation text NOT NULL DEFAULT 'unreconciled',
        ADD COLUMN reconciled_at timestamptz,
        ADD CONSTRAINT restaurant_orders_reconciliation_check
          CHECK (reconciliation IN (${list(ORDERING_RECONCILIATIONS)})),
        ADD CONSTRAINT restaurant_orders_reconciled_has_instant
          CHECK ((reconciliation = 'unreconciled') = (reconciled_at IS NULL))
    `);
    await queryRunner.query(`
      CREATE FUNCTION restaurant_orders_reconciliation_guard() RETURNS trigger AS $$
      BEGIN
        IF OLD.reconciliation <> 'unreconciled'
           AND (NEW.reconciliation IS DISTINCT FROM OLD.reconciliation
                OR NEW.reconciled_at IS DISTINCT FROM OLD.reconciled_at) THEN
          RAISE EXCEPTION 'restaurant_orders: a reconciled claim is settled once'
            USING ERRCODE = '0A000';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER restaurant_orders_reconciliation_guard
      BEFORE UPDATE ON restaurant_orders
      FOR EACH ROW EXECUTE FUNCTION restaurant_orders_reconciliation_guard()
    `);

    await queryRunner.query(`
      CREATE TABLE restaurant_ordering_statements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        provider text NOT NULL,
        partner_id uuid NOT NULL,
        reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 100),
        period_start date NOT NULL,
        period_end date NOT NULL,
        recorded_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT restaurant_ordering_statements_reference_unique UNIQUE (provider, reference),
        CONSTRAINT restaurant_ordering_statements_period CHECK (period_end >= period_start)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX restaurant_ordering_statements_recent
        ON restaurant_ordering_statements (created_at DESC, id DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE restaurant_ordering_statement_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        statement_id uuid NOT NULL REFERENCES restaurant_ordering_statements (id),
        position integer NOT NULL CHECK (position >= 0),
        provider_order_id text NOT NULL CHECK (char_length(provider_order_id) BETWEEN 1 AND 200),
        order_id uuid REFERENCES restaurant_orders (id),
        verdict text NOT NULL,
        outcome text NOT NULL,
        commission_minor bigint NOT NULL CHECK (commission_minor >= 0),
        currency char(3) NOT NULL,
        note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 200),
        CONSTRAINT restaurant_ordering_statement_lines_verdict_check
          CHECK (verdict IN (${list(ORDERING_STATEMENT_VERDICTS)})),
        CONSTRAINT restaurant_ordering_statement_lines_outcome_check
          CHECK (outcome IN (${list(ORDERING_STATEMENT_OUTCOMES)})),
        CONSTRAINT restaurant_ordering_statement_lines_unknown_has_no_order
          CHECK ((outcome = 'unknown_order') = (order_id IS NULL)),
        CONSTRAINT restaurant_ordering_statement_lines_position UNIQUE (statement_id, position)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX restaurant_ordering_statement_lines_decides_once
        ON restaurant_ordering_statement_lines (order_id)
        WHERE outcome IN ('settled', 'rejected')
    `);
    for (const statement of appendOnlyStatements('restaurant_ordering_statement_lines')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS restaurant_ordering_statement_lines_no_truncate ON restaurant_ordering_statement_lines`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS restaurant_ordering_statement_lines_no_change ON restaurant_ordering_statement_lines`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_ordering_statement_lines`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS restaurant_ordering_statement_lines_append_only()`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS restaurant_ordering_statements`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS restaurant_orders_reconciliation_guard ON restaurant_orders`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS restaurant_orders_reconciliation_guard()`);
    await queryRunner.query(`
      ALTER TABLE restaurant_orders
        DROP CONSTRAINT IF EXISTS restaurant_orders_reconciled_has_instant,
        DROP CONSTRAINT IF EXISTS restaurant_orders_reconciliation_check,
        DROP COLUMN IF EXISTS reconciled_at,
        DROP COLUMN IF EXISTS reconciliation
    `);
  }
}

/** The function and two triggers that make one table append-only (the ledger rule). */
function appendOnlyStatements(table: string): string[] {
  return [
    `CREATE FUNCTION ${table}_append_only() RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION '${table} is append-only' USING ERRCODE = '0A000';
     END;
     $$ LANGUAGE plpgsql`,
    `CREATE TRIGGER ${table}_no_change BEFORE UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION ${table}_append_only()`,
    `CREATE TRIGGER ${table}_no_truncate BEFORE TRUNCATE ON ${table}
     FOR EACH STATEMENT EXECUTE FUNCTION ${table}_append_only()`,
  ];
}
