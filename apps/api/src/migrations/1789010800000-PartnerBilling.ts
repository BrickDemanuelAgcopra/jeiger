/**
 * Partner billing — P106b · TASK-106b (`MON-3`; feature map §39 "pay monthly
 * membership"; ADR-163).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `partner_billing_accounts` | the member of a business whose saved card pays its statements |
 * | `partner_membership_months` | the billing run's decision about one certification's membership for one month |
 * | `partner_statements` | one certification's bill for one month, in one currency |
 * | `partner_statement_lines` | one commission entry, on the one statement that billed it (append-only) |
 *
 * `certifications` gains `billing_status`: `past_due` withholds the badge and
 * new referrals until the certification's failed statements are paid.
 *
 * ## What the database holds
 *
 * 1. **A statement's arithmetic is a CHECK**: the amount is the total when it
 *    is positive, the credit carried forward the total when it is negative,
 *    and the total is membership + commission + credit brought.
 * 2. **One statement per certification, month and currency**, and **one
 *    membership decision per certification and month**
 *    (`partner_membership_months`' key, written by the run that first sees the
 *    certification `certified` that month, whether or not anything was owed) —
 *    two runs bill once, and a free month is not asked about again.
 * 3. **A commission entry is billed once** (`UNIQUE (entry_id)` on the lines),
 *    whatever month it lands in. Lines are append-only.
 * 4. `fee_schedule` and `transactions` learn `certified_membership`, and
 *    `transactions` the `partner_statement` type — the P75 rule, as in
 *    `DonationFeeStream`: a CHECK built from `${list(X)}` never widens on a
 *    database created earlier, so each catalogue change is a migration.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CERTIFICATION_BILLING_STATUSES,
  FEE_STREAMS,
  PARTNER_STATEMENT_STATUSES,
  TRANSACTION_TYPES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogues before this migration, for `down`. */
const PRE_P106B_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'certified_membership');
const PRE_P106B_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'partner_statement');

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

export class PartnerBilling1789010800000 implements MigrationInterface {
  name = 'PartnerBilling1789010800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);

    await queryRunner.query(`
      ALTER TABLE certifications
        ADD COLUMN billing_status text NOT NULL DEFAULT 'current',
        ADD CONSTRAINT certifications_billing_status_check
          CHECK (billing_status IN (${list(CERTIFICATION_BILLING_STATUSES)}))
    `);

    await queryRunner.query(`
      CREATE TABLE partner_billing_accounts (
        business_id uuid PRIMARY KEY,
        billing_user_id uuid,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE partner_statements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        certification_id uuid NOT NULL REFERENCES certifications (id),
        program_id uuid NOT NULL REFERENCES certified_programs (id),
        business_id uuid NOT NULL,
        month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        currency char(3) NOT NULL,
        membership_minor bigint NOT NULL,
        membership_fee_schedule_id uuid,
        commission_minor bigint NOT NULL,
        credit_brought_minor bigint NOT NULL,
        amount_minor bigint NOT NULL,
        credit_carried_minor bigint NOT NULL,
        billing_user_id uuid,
        status text NOT NULL,
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        transaction_id uuid,
        last_error text,
        paid_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT partner_statements_month_unique UNIQUE (certification_id, month, currency),
        CONSTRAINT partner_statements_status_check
          CHECK (status IN (${list(PARTNER_STATEMENT_STATUSES)})),
        CONSTRAINT partner_statements_signs_check
          CHECK (membership_minor >= 0 AND credit_brought_minor <= 0
                 AND amount_minor >= 0 AND credit_carried_minor <= 0),
        CONSTRAINT partner_statements_arithmetic_check
          CHECK (amount_minor = GREATEST(membership_minor + commission_minor + credit_brought_minor, 0)
                 AND credit_carried_minor
                     = LEAST(membership_minor + commission_minor + credit_brought_minor, 0)),
        -- A month that owed nothing is never a charge, and a charge is never for nothing.
        CONSTRAINT partner_statements_nothing_due_check
          CHECK ((status = 'nothing_due') = (amount_minor = 0)),
        CONSTRAINT partner_statements_paid_check CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
        CONSTRAINT partner_statements_membership_cited_check
          CHECK (membership_fee_schedule_id IS NOT NULL OR membership_minor = 0)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partner_statements_one_membership
        ON partner_statements (certification_id, month)
        WHERE membership_fee_schedule_id IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX partner_statements_business ON partner_statements (business_id, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX partner_statements_open ON partner_statements (status, created_at)
        WHERE status IN ('pending', 'failed')`,
    );

    await queryRunner.query(`
      CREATE TABLE partner_membership_months (
        certification_id uuid NOT NULL REFERENCES certifications (id),
        month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        membership_minor bigint NOT NULL CHECK (membership_minor >= 0),
        statement_id uuid REFERENCES partner_statements (id),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT partner_membership_months_pkey PRIMARY KEY (certification_id, month),
        CONSTRAINT partner_membership_months_billed_check
          CHECK (membership_minor = 0 OR statement_id IS NOT NULL)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE partner_statement_lines (
        statement_id uuid NOT NULL REFERENCES partner_statements (id),
        entry_id uuid NOT NULL REFERENCES referral_commission_entries (id),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT partner_statement_lines_entry_unique UNIQUE (entry_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX partner_statement_lines_statement ON partner_statement_lines (statement_id)`,
    );
    await queryRunner.query(`
      CREATE FUNCTION partner_statement_lines_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'partner_statement_lines is append-only' USING ERRCODE = '0A000';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_statement_lines_no_change
        BEFORE UPDATE OR DELETE ON partner_statement_lines
        FOR EACH ROW EXECUTE FUNCTION partner_statement_lines_append_only()
    `);
    await queryRunner.query(`
      CREATE TRIGGER partner_statement_lines_no_truncate
        BEFORE TRUNCATE ON partner_statement_lines
        FOR EACH STATEMENT EXECUTE FUNCTION partner_statement_lines_append_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'certified_membership')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'certified_membership' OR type = 'partner_statement') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: certified_membership or partner_statement rows exist.');
    }
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS partner_statement_lines_no_truncate ON partner_statement_lines`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS partner_statement_lines_no_change ON partner_statement_lines`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS partner_statement_lines`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS partner_statement_lines_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS partner_membership_months`);
    await queryRunner.query(`DROP TABLE IF EXISTS partner_statements`);
    await queryRunner.query(`DROP TABLE IF EXISTS partner_billing_accounts`);
    await queryRunner.query(`
      ALTER TABLE certifications
        DROP CONSTRAINT IF EXISTS certifications_billing_status_check,
        DROP COLUMN IF EXISTS billing_status
    `);
    await writeChecks(queryRunner, PRE_P106B_STREAMS, PRE_P106B_TYPES);
  }
}
