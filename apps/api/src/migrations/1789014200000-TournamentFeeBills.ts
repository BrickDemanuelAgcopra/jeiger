/**
 * Offline-entry fee bills and the doubles payer — TASK-244h (`TRN-5`; PDD §8.14
 * "Money", PRD §12 q1362, q1363).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `tournament_fee_bills` | one tournament's bill to its organizer for the platform fees of its offline shares that ended paid — written once after `ends_at` or a cancellation (`UNIQUE (tournament_id)`), `none` when nothing was owed, charged off-session on the organizer's saved card and retried |
 * | `tournament_organizer_standings` | one organizer's standing for fee bills (`good` / `past_due`), a column beside the bills that payment restores |
 *
 * `tournament_entry_payments` gains `paid_by_user_id`: who paid a share by
 * card — the member, or the entry's captain paying a partner's share (q1362).
 * `payer_user_id` stays the member whose share it is.
 *
 * ## What the database holds
 *
 * 1. **One bill per tournament**, and its arithmetic: `none` exactly when the
 *    amount is 0, `paid` only with a charge and a time, `waived` only with a
 *    reason.
 * 2. `transactions` learns the `tournament_fee_bill` type — the P75 rule: a
 *    CHECK built from `${list(X)}` never widens on a database created earlier.
 * 3. An attempt is claimed with a lease (`claimed_until`), so the sweep and
 *    the organizer's own "pay now" never charge one bill at once.
 * 4. A bill outlives its organizer's erasure (`organizer_user_id` nullable):
 *    it is a financial record the ledger also holds.
 *
 * **Backward-compatible.** Two new tables, a nullable column and a widened
 * CHECK; the release before writes none of them. `down` refuses while a
 * ledger row names the new type — the ledger is never edited.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  TOURNAMENT_FEE_BILL_STATUSES,
  TOURNAMENT_ORGANIZER_STANDINGS,
  TRANSACTION_TYPES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogue before this migration, for `down`. */
const PRE_244H_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'tournament_fee_bill');

async function writeTypeCheck(queryRunner: QueryRunner, types: readonly string[]): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_type_check,
      ADD CONSTRAINT transactions_type_check CHECK (type IN (${list(types)}))
  `);
}

export class TournamentFeeBills1789014200000 implements MigrationInterface {
  name = 'TournamentFeeBills1789014200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeTypeCheck(queryRunner, TRANSACTION_TYPES);

    await queryRunner.query(
      `ALTER TABLE tournament_entry_payments ADD COLUMN paid_by_user_id uuid`,
    );

    await queryRunner.query(`
      CREATE TABLE tournament_fee_bills (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tournament_id uuid NOT NULL REFERENCES tournaments (id),
        organizer_user_id uuid,
        currency text NOT NULL,
        amount_minor bigint NOT NULL,
        status text NOT NULL,
        attempts int NOT NULL DEFAULT 0,
        next_attempt_at timestamptz,
        claimed_until timestamptz,
        transaction_id uuid,
        paid_at timestamptz,
        waived_by uuid,
        waived_reason text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tournament_fee_bills_status_check
          CHECK (status IN (${list(TOURNAMENT_FEE_BILL_STATUSES)})),
        CONSTRAINT tournament_fee_bills_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT tournament_fee_bills_amount_check CHECK (amount_minor >= 0),
        CONSTRAINT tournament_fee_bills_attempts_check CHECK (attempts >= 0),
        CONSTRAINT tournament_fee_bills_none_check CHECK (status <> 'none' OR amount_minor = 0),
        CONSTRAINT tournament_fee_bills_zero_check CHECK (amount_minor > 0 OR status = 'none'),
        CONSTRAINT tournament_fee_bills_paid_check
          CHECK (status <> 'paid' OR (paid_at IS NOT NULL AND transaction_id IS NOT NULL)),
        CONSTRAINT tournament_fee_bills_waived_check
          CHECK (status <> 'waived' OR waived_reason IS NOT NULL),
        CONSTRAINT tournament_fee_bills_reason_check CHECK (char_length(waived_reason) <= 500),
        CONSTRAINT tournament_fee_bills_tournament_key UNIQUE (tournament_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX tournament_fee_bills_due_idx ON tournament_fee_bills (next_attempt_at)
         WHERE status = 'pending'`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_fee_bills_organizer_idx
         ON tournament_fee_bills (organizer_user_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE tournament_organizer_standings (
        user_id uuid PRIMARY KEY,
        standing text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tournament_organizer_standings_standing_check
          CHECK (standing IN (${list(TOURNAMENT_ORGANIZER_STANDINGS)}))
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*) AS n FROM transactions WHERE type = 'tournament_fee_bill'`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Transactions are the ledger.
      throw new Error('Refusing to revert: tournament_fee_bill ledger rows exist.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_organizer_standings`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_fee_bills`);
    await queryRunner.query(
      `ALTER TABLE tournament_entry_payments DROP COLUMN IF EXISTS paid_by_user_id`,
    );
    await writeTypeCheck(queryRunner, PRE_244H_TYPES);
  }
}
