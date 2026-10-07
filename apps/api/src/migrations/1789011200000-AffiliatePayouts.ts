/**
 * Affiliate payouts, and the ordering provider an integration partner is —
 * TASK-106i (`MON-4`; feature map §39 "payouts"; PRD §12 q882; ADR-167).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `affiliate_payouts` | one Connect transfer owed to one partner in one currency |
 * | `affiliate_payout_lines` | one commission entry a payout claimed (append-only) |
 *
 * ## What the database holds
 *
 * 1. **An entry is paid at most once** — `UNIQUE (entry_id)` on the lines. A
 *    payout claims entries, never a date range (the TASK-106b rule).
 * 2. **A payout is positive**, and a `paid` one says when and which transfer.
 * 3. **A line is the entry it claims**: same partner, kind, amount and currency
 *    (a composite foreign key onto the entry), and append-only by trigger.
 * 4. `partners.ordering_provider` — set only on an `integration` partner, one
 *    live partner per provider (a partial unique index).
 *
 * Reversible: `down` drops the payouts and their lines, while the ledger's
 * `payout` rows (which name each payout in their metadata) stay — the money
 * that left is still accounted for.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { AFFILIATE_ENTRY_KINDS, AFFILIATE_PAYOUT_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class AffiliatePayouts1789011200000 implements MigrationInterface {
  name = 'AffiliatePayouts1789011200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE partners
        ADD COLUMN ordering_provider text,
        ADD CONSTRAINT partners_ordering_provider_shape
          CHECK (ordering_provider ~ '^[a-z][a-z0-9_]{1,39}$'),
        ADD CONSTRAINT partners_ordering_provider_is_integration
          CHECK (ordering_provider IS NULL OR kind = 'integration')
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX partners_one_live_ordering_provider ON partners (ordering_provider)
      WHERE ordering_provider IS NOT NULL AND state <> 'terminated'
    `);

    // The lines' composite foreign key needs a key to point at.
    await queryRunner.query(`
      ALTER TABLE affiliate_commission_entries
        ADD CONSTRAINT affiliate_commission_entries_payout_key
          UNIQUE (id, partner_id, kind, amount_minor, currency)
    `);

    await queryRunner.query(`
      CREATE TABLE affiliate_payouts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        partner_id uuid NOT NULL REFERENCES partners (id),
        currency char(3) NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        status text NOT NULL DEFAULT 'pending',
        attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 200),
        transaction_id uuid,
        transfer_ref text,
        created_at timestamptz NOT NULL DEFAULT now(),
        paid_at timestamptz,
        CONSTRAINT affiliate_payouts_status_check CHECK (status IN (${list(AFFILIATE_PAYOUT_STATUSES)})),
        CONSTRAINT affiliate_payouts_paid_has_transfer
          CHECK ((status = 'paid') = (paid_at IS NOT NULL AND transfer_ref IS NOT NULL)),
        CONSTRAINT affiliate_payouts_key UNIQUE (id, partner_id, currency)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX affiliate_payouts_partner ON affiliate_payouts (partner_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(`
      CREATE INDEX affiliate_payouts_retry ON affiliate_payouts (created_at)
      WHERE status <> 'paid'
    `);

    await queryRunner.query(`
      CREATE TABLE affiliate_payout_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        payout_id uuid NOT NULL,
        entry_id uuid NOT NULL,
        partner_id uuid NOT NULL,
        kind text NOT NULL,
        amount_minor bigint NOT NULL CHECK (amount_minor > 0),
        currency char(3) NOT NULL,
        CONSTRAINT affiliate_payout_lines_kind_check CHECK (kind IN (${list(AFFILIATE_ENTRY_KINDS)})),
        CONSTRAINT affiliate_payout_lines_entry_once UNIQUE (entry_id),
        CONSTRAINT affiliate_payout_lines_payout
          FOREIGN KEY (payout_id, partner_id, currency)
          REFERENCES affiliate_payouts (id, partner_id, currency),
        CONSTRAINT affiliate_payout_lines_entry
          FOREIGN KEY (entry_id, partner_id, kind, amount_minor, currency)
          REFERENCES affiliate_commission_entries (id, partner_id, kind, amount_minor, currency)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX affiliate_payout_lines_payout ON affiliate_payout_lines (payout_id)`,
    );
    for (const statement of appendOnlyStatements('affiliate_payout_lines')) {
      // oxlint-disable-next-line no-await-in-loop -- DDL, one statement at a time.
      await queryRunner.query(statement);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS affiliate_payout_lines_no_truncate ON affiliate_payout_lines`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS affiliate_payout_lines_no_change ON affiliate_payout_lines`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_payout_lines`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS affiliate_payout_lines_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS affiliate_payouts`);
    await queryRunner.query(`
      ALTER TABLE affiliate_commission_entries
        DROP CONSTRAINT IF EXISTS affiliate_commission_entries_payout_key
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS partners_one_live_ordering_provider`);
    await queryRunner.query(`
      ALTER TABLE partners
        DROP CONSTRAINT IF EXISTS partners_ordering_provider_is_integration,
        DROP CONSTRAINT IF EXISTS partners_ordering_provider_shape,
        DROP COLUMN IF EXISTS ordering_provider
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
