/**
 * SDK billing — TASK-107d (`MON-4` "SDK licensing"; feature map §39 "SDK
 * license manager, keys, usage metering, revenue-share"; ADR-173).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `sdk_invoices` | one licence's bill for one UTC month: its `licence` invoice (priced on the month's metered calls) or its `rev_share` statement (priced on the gross the licensee declared) |
 *
 * `sdk_licences` gains:
 *
 * - `billing_status` — `past_due` while a bill of the licence has failed,
 *   which stops its keys (402) until it is paid; beside `state`, never a state
 *   an administrator would have to undo (the P106b rule);
 * - `payer_user_id` — the member whose saved card the next bill is charged to;
 * - `activated_at` — the first activation: a licence never activated owes
 *   nothing, and none is owed for a month before it;
 * - `ended_at` — when it was ended: no month after it is owed.
 *
 * Licences already active or suspended are treated as activated **now**, so
 * no month before billing existed is ever invoiced; one already ended was
 * never billed and owes nothing.
 *
 * ## What the database holds
 *
 * 1. **One bill per licence, month and kind** (`UNIQUE (licence_id, month,
 *    kind)`): two runs raise an invoice once, and a statement is declared once.
 * 2. **The base is the kind's**: an invoice carries calls, a statement a gross
 *    (`base`), and a statement's amount never exceeds its gross.
 * 3. **A bill is never for nothing**: `nothing_due` exactly when the amount is
 *    zero; only an unpriced invoice has no currency.
 * 4. `fee_schedule` and `transactions` learn the `sdk_licence` and
 *    `sdk_rev_share` streams, and `transactions` the `sdk_licence` type — the
 *    P75 rule: a CHECK built from `${list(X)}` never widens on a database
 *    created earlier, so each catalogue change is a migration.
 *
 * `down` drops freely but refuses while a ledger or fee row names a new stream
 * or the new type: those are the ledger, never edited.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  FEE_STREAMS,
  SDK_BILLING_STATUSES,
  SDK_INVOICE_KINDS,
  SDK_INVOICE_STATUSES,
  TRANSACTION_TYPES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_STREAMS: ReadonlySet<string> = new Set(['sdk_licence', 'sdk_rev_share']);
/** The catalogues before this migration, for `down`. */
const PRE_P107D_STREAMS = FEE_STREAMS.filter((stream) => !NEW_STREAMS.has(stream));
const PRE_P107D_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'sdk_licence');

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

export class SdkBilling1789011900000 implements MigrationInterface {
  name = 'SdkBilling1789011900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);

    await queryRunner.query(`
      ALTER TABLE sdk_licences
        ADD COLUMN billing_status text NOT NULL DEFAULT 'current',
        ADD COLUMN payer_user_id uuid,
        ADD COLUMN activated_at timestamptz,
        ADD COLUMN ended_at timestamptz,
        ADD CONSTRAINT sdk_licences_billing_status_check
          CHECK (billing_status IN (${list(SDK_BILLING_STATUSES)})),
        ADD CONSTRAINT sdk_licences_activated_check
          CHECK (state = 'draft' OR state = 'ended' OR activated_at IS NOT NULL),
        ADD CONSTRAINT sdk_licences_ended_check CHECK ((state = 'ended') = (ended_at IS NOT NULL))
    `);
    await queryRunner.query(`
      UPDATE sdk_licences
         SET activated_at = CASE WHEN state IN ('active', 'suspended') THEN now() END,
             ended_at = CASE WHEN state = 'ended' THEN updated_at END
    `);

    await queryRunner.query(`
      CREATE TABLE sdk_invoices (
        id               uuid        NOT NULL DEFAULT gen_random_uuid(),
        licence_id       uuid        NOT NULL REFERENCES sdk_licences (id),
        partner_id       uuid        NOT NULL,
        business_id      uuid        NOT NULL,
        month            text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        kind             text        NOT NULL,
        base             bigint      NOT NULL CHECK (base >= 0),
        currency         char(3),
        fee_schedule_id  uuid,
        amount_minor     bigint      NOT NULL CHECK (amount_minor >= 0),
        payer_user_id    uuid,
        declared_by      uuid,
        status           text        NOT NULL,
        attempts         integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        transaction_id   uuid,
        last_error       text,
        paid_at          timestamptz,
        created_at       timestamptz NOT NULL DEFAULT now(),
        updated_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT sdk_invoices_pkey PRIMARY KEY (id),
        CONSTRAINT sdk_invoices_month_unique UNIQUE (licence_id, month, kind),
        CONSTRAINT sdk_invoices_kind_check CHECK (kind IN (${list(SDK_INVOICE_KINDS)})),
        CONSTRAINT sdk_invoices_status_check CHECK (status IN (${list(SDK_INVOICE_STATUSES)})),
        -- A bill that owed nothing is never a charge, and a charge is never for nothing.
        CONSTRAINT sdk_invoices_nothing_due_check CHECK ((status = 'nothing_due') = (amount_minor = 0)),
        CONSTRAINT sdk_invoices_paid_check CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
        -- Only a licence month no row priced lacks a currency; a statement is in the declared one.
        CONSTRAINT sdk_invoices_currency_check CHECK (
          currency IS NOT NULL
          OR (kind = 'licence' AND fee_schedule_id IS NULL AND status = 'nothing_due')),
        -- An unpriced bill charges nothing (ADR-173 §2).
        CONSTRAINT sdk_invoices_priced_check CHECK (fee_schedule_id IS NOT NULL OR amount_minor = 0),
        -- A share is never more than the gross it is a share of (ADR-173 §3).
        CONSTRAINT sdk_invoices_share_check CHECK (kind <> 'rev_share' OR amount_minor <= base)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX sdk_invoices_licence_idx ON sdk_invoices (licence_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX sdk_invoices_list_idx ON sdk_invoices (created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX sdk_invoices_open_idx ON sdk_invoices (status, created_at)
        WHERE status IN ('pending', 'failed')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream IN ('sdk_licence', 'sdk_rev_share'))
            + (SELECT count(*) FROM transactions
                WHERE stream IN ('sdk_licence', 'sdk_rev_share') OR type = 'sdk_licence') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: sdk_licence or sdk_rev_share fee or ledger rows exist.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS sdk_invoices`);
    await queryRunner.query(`
      ALTER TABLE sdk_licences
        DROP CONSTRAINT IF EXISTS sdk_licences_ended_check,
        DROP CONSTRAINT IF EXISTS sdk_licences_activated_check,
        DROP CONSTRAINT IF EXISTS sdk_licences_billing_status_check,
        DROP COLUMN IF EXISTS ended_at,
        DROP COLUMN IF EXISTS activated_at,
        DROP COLUMN IF EXISTS payer_user_id,
        DROP COLUMN IF EXISTS billing_status
    `);
    await writeChecks(queryRunner, PRE_P107D_STREAMS, PRE_P107D_TYPES);
  }
}
