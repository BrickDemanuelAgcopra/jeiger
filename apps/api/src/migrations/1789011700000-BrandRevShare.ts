/**
 * A white-label brand operator's share of JEIGER's fee, and its payouts —
 * P107 · TASK-107i (`MON-4`; feature map §39 "Brand/tenant manager (…
 * payment accounts)"; ADR-171).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `brand_rev_share_entries` | the operator's share decided for one `transactions` row: a brand charge (`accrual`) or a refund or lost chargeback of one (`reversal`) — append-only |
 * | `brand_payouts` | one Connect transfer owed to one brand's operator in one currency |
 * | `brand_payout_lines` | one entry a payout claimed — append-only |
 *
 * ## What the database holds
 *
 * 1. **A movement is decided once** — `UNIQUE (transaction_id)` on the entries,
 *    an unpriced charge included (a zero accrual), so the sweep that finds
 *    undecided brand rows never returns one twice. An accrual is its own
 *    charge; a reversal names the charge it reverses and cites no fee row.
 * 2. **An entry is paid at most once** — `UNIQUE (entry_id)` on the lines, and
 *    a line is the entry it claims (a composite foreign key: same brand, kind,
 *    amount and currency). ADR-167's shape.
 * 3. **A payout is positive**, and a `paid` one says when and which transfer.
 * 4. `fee_schedule` (and, for symmetry, `transactions`) learn the
 *    `brand_rev_share` stream.
 *
 * No foreign key onto `brands` or `partners` (monetization's tables, ADR-170's
 * reason); the entries reference `transactions`, whose rows are never deleted.
 * The two append-only tables carry **row** triggers only: the suites that
 * `TRUNCATE transactions … CASCADE` reach them, and a TRUNCATE trigger would
 * refuse every one of those resets.
 *
 * Backward-compatible with the release before it: three new tables nothing
 * earlier reads, and wider CHECKs. `down` refuses only while a
 * `brand_rev_share` fee row exists (the CHECK could not be narrowed past it);
 * the ledger's `payout` rows the payouts made stay, so the money that left is
 * still accounted for.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BRAND_PAYOUT_STATUSES, BRAND_REV_SHARE_ENTRY_KINDS, FEE_STREAMS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogue before this migration, for `down`. */
const PRE_P107I_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'brand_rev_share');

async function writeStreamChecks(
  queryRunner: QueryRunner,
  streams: readonly string[],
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
}

/** The function and the row trigger that make one table append-only. */
function appendOnlyStatements(table: string): string[] {
  return [
    `CREATE FUNCTION ${table}_append_only() RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION '${table} is append-only' USING ERRCODE = '0A000';
     END;
     $$ LANGUAGE plpgsql`,
    `CREATE TRIGGER ${table}_no_change BEFORE UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION ${table}_append_only()`,
  ];
}

export class BrandRevShare1789011700000 implements MigrationInterface {
  name = 'BrandRevShare1789011700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeStreamChecks(queryRunner, FEE_STREAMS);

    await queryRunner.query(`
      CREATE TABLE brand_rev_share_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id uuid NOT NULL,
        kind text NOT NULL,
        transaction_id uuid NOT NULL REFERENCES transactions (id),
        charge_id uuid NOT NULL REFERENCES transactions (id),
        basis_minor bigint NOT NULL CHECK (basis_minor >= 0),
        amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
        currency char(3) NOT NULL,
        fee_schedule_id uuid,
        partner_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT brand_rev_share_entries_kind_check
          CHECK (kind IN (${list(BRAND_REV_SHARE_ENTRY_KINDS)})),
        CONSTRAINT brand_rev_share_entries_once UNIQUE (transaction_id),
        CONSTRAINT brand_rev_share_entries_accrual_is_charge
          CHECK ((kind = 'accrual') = (transaction_id = charge_id)),
        CONSTRAINT brand_rev_share_entries_reversal_cites_no_row
          CHECK (kind = 'accrual' OR (fee_schedule_id IS NULL AND partner_id IS NULL)),
        CONSTRAINT brand_rev_share_entries_payout_key
          UNIQUE (id, brand_id, kind, amount_minor, currency)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX brand_rev_share_entries_brand ON brand_rev_share_entries (brand_id, currency, created_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX brand_rev_share_entries_charge ON brand_rev_share_entries (charge_id)`,
    );
    for (const statement of appendOnlyStatements('brand_rev_share_entries')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }

    await queryRunner.query(`
      CREATE TABLE brand_payouts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id uuid NOT NULL,
        partner_id uuid NOT NULL,
        currency char(3) NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        status text NOT NULL DEFAULT 'pending',
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 200),
        transaction_id uuid,
        transfer_ref text,
        created_at timestamptz NOT NULL DEFAULT now(),
        paid_at timestamptz,
        CONSTRAINT brand_payouts_status_check CHECK (status IN (${list(BRAND_PAYOUT_STATUSES)})),
        CONSTRAINT brand_payouts_paid_has_transfer
          CHECK ((status = 'paid') = (paid_at IS NOT NULL AND transfer_ref IS NOT NULL)),
        CONSTRAINT brand_payouts_key UNIQUE (id, brand_id, currency)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX brand_payouts_brand ON brand_payouts (brand_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX brand_payouts_list ON brand_payouts (created_at DESC, id DESC)`,
    );
    await queryRunner.query(`
      CREATE INDEX brand_payouts_retry ON brand_payouts (created_at) WHERE status <> 'paid'
    `);

    await queryRunner.query(`
      CREATE TABLE brand_payout_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        payout_id uuid NOT NULL,
        entry_id uuid NOT NULL,
        brand_id uuid NOT NULL,
        kind text NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        currency char(3) NOT NULL,
        CONSTRAINT brand_payout_lines_kind_check CHECK (kind IN (${list(BRAND_REV_SHARE_ENTRY_KINDS)})),
        CONSTRAINT brand_payout_lines_entry_once UNIQUE (entry_id),
        CONSTRAINT brand_payout_lines_payout
          FOREIGN KEY (payout_id, brand_id, currency)
          REFERENCES brand_payouts (id, brand_id, currency),
        CONSTRAINT brand_payout_lines_entry
          FOREIGN KEY (entry_id, brand_id, kind, amount_minor, currency)
          REFERENCES brand_rev_share_entries (id, brand_id, kind, amount_minor, currency)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX brand_payout_lines_payout ON brand_payout_lines (payout_id)`,
    );
    for (const statement of appendOnlyStatements('brand_payout_lines')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*) AS n FROM fee_schedule WHERE stream = 'brand_rev_share'`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited, and the stream CHECK cannot be narrowed past one.
      throw new Error('Refusing to revert: brand_rev_share fee rows exist.');
    }
    for (const table of ['brand_payout_lines', 'brand_rev_share_entries']) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(`DROP TRIGGER IF EXISTS ${table}_no_change ON ${table}`);
    }
    await queryRunner.query(`DROP TABLE IF EXISTS brand_payout_lines`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS brand_payout_lines_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS brand_payouts`);
    await queryRunner.query(`DROP TABLE IF EXISTS brand_rev_share_entries`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS brand_rev_share_entries_append_only()`);
    await writeStreamChecks(queryRunner, PRE_P107I_STREAMS);
  }
}
