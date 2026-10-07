/**
 * Data licence invoicing — TASK-106j (`MON-3`; feature map §39 "licensing
 * terms"; ADR-168).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `data_licence_invoices` | one licence's fee for one delivery period (`export`, a month or an ISO week) |
 *
 * `data_licences` gains:
 *
 * - `billing_status` — `past_due` while an invoice of the licence has failed,
 *   which stops delivery until it is paid; beside `status`, never a state an
 *   administrator would have to undo (the P106b rule);
 * - `payer_user_id` — the member whose saved card the next invoice is charged
 *   to: whoever accepted the terms, until a member holding
 *   `permission.billing.manage` takes it over.
 *
 * ## What the database holds
 *
 * 1. **One invoice per licence and period** (`UNIQUE (licence_id, period)`):
 *    the billing run and a release asked for in the same period raise it once.
 * 2. **The arithmetic is a CHECK**: the amount is the price the licence's
 *    frozen terms fix (`dataLicenceInvoiceTermsOf`), so a free period is
 *    `nothing_due` and a charge is never for nothing.
 * 3. `fee_schedule` and `transactions` learn the `data_licence` stream, and
 *    `transactions` the `data_licence` type — the P75 rule, as in
 *    `PartnerBilling`: a CHECK built from `${list(X)}` never widens on a
 *    database created earlier, so each catalogue change is a migration.
 *
 * `down` drops freely but refuses while a ledger or fee row names the new
 * stream or type: those are the ledger, never edited.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  DATA_LICENCE_BILLING_STATUSES,
  DATA_LICENCE_INVOICE_STATUSES,
  FEE_STREAMS,
  TRANSACTION_TYPES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogues before this migration, for `down`. */
const PRE_P106J_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'data_licence');
const PRE_P106J_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'data_licence');

async function writeChecks(
  queryRunner: QueryRunner,
  streams: readonly string[],
  types: readonly string[],
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE fee_schedule
      DROP CONSTRAINT fee_schedule_stream_check,
      ADD CONSTRAINT fee_schedule_stream_check CHECK (stream IN (${list(streams)}))
  `);
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_stream_check,
      ADD CONSTRAINT transactions_stream_check
        CHECK (stream IS NULL OR stream IN (${list(streams)}))
  `);
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_type_check,
      ADD CONSTRAINT transactions_type_check CHECK (type IN (${list(types)}))
  `);
}

export class DataLicenceBilling1789011300000 implements MigrationInterface {
  name = 'DataLicenceBilling1789011300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);

    await queryRunner.query(`
      ALTER TABLE data_licences
        ADD COLUMN billing_status text NOT NULL DEFAULT 'current',
        ADD COLUMN payer_user_id uuid,
        ADD CONSTRAINT data_licences_billing_status_check
          CHECK (billing_status IN (${list(DATA_LICENCE_BILLING_STATUSES)}))
    `);
    // Every licence accepted before invoicing existed is paid for by whoever accepted it.
    await queryRunner.query(
      `UPDATE data_licences SET payer_user_id = accepted_by WHERE accepted_by IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE data_licence_invoices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        licence_id uuid NOT NULL REFERENCES data_licences (id),
        business_id uuid NOT NULL,
        period text NOT NULL
          CHECK (period ~ '^(export|[0-9]{4}-(0[1-9]|1[0-2])|[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3]))$'),
        currency char(3) NOT NULL,
        price_minor bigint NOT NULL,
        amount_minor bigint NOT NULL,
        payer_user_id uuid,
        status text NOT NULL,
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        transaction_id uuid,
        last_error text,
        paid_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT data_licence_invoices_period_unique UNIQUE (licence_id, period),
        CONSTRAINT data_licence_invoices_status_check
          CHECK (status IN (${list(DATA_LICENCE_INVOICE_STATUSES)})),
        -- One period's fee is the whole agreed price (ADR-168 §1).
        CONSTRAINT data_licence_invoices_arithmetic_check
          CHECK (price_minor >= 0 AND amount_minor = price_minor),
        -- A period that owed nothing is never a charge, and a charge is never for nothing.
        CONSTRAINT data_licence_invoices_nothing_due_check
          CHECK ((status = 'nothing_due') = (amount_minor = 0)),
        CONSTRAINT data_licence_invoices_paid_check CHECK ((status = 'paid') = (paid_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX data_licence_invoices_licence ON data_licence_invoices (licence_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_licence_invoices_list ON data_licence_invoices (created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX data_licence_invoices_open ON data_licence_invoices (status, created_at)
        WHERE status IN ('pending', 'failed')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'data_licence')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'data_licence' OR type = 'data_licence') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: data_licence fee or ledger rows exist.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS data_licence_invoices`);
    await queryRunner.query(`
      ALTER TABLE data_licences
        DROP CONSTRAINT IF EXISTS data_licences_billing_status_check,
        DROP COLUMN IF EXISTS payer_user_id,
        DROP COLUMN IF EXISTS billing_status
    `);
    await writeChecks(queryRunner, PRE_P106J_STREAMS, PRE_P106J_TYPES);
  }
}
