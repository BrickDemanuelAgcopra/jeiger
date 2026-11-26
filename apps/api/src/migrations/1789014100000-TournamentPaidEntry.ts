/**
 * Paid tournament entry — TASK-244c (`TRN-5`; PDD §8.14 "Money", PRD §12 q1354,
 * q1357, q1359).
 *
 * ## What one row is
 *
 * | table | what one row is |
 * |---|---|
 * | `tournament_entry_payment_attempts` | one card charge raised for a share — every attempt, so a late success on an earlier one still finds its share (`UNIQUE (transaction_id)`) |
 * | `tournament_entry_payments` | one member's share of a paid entry — its rail, its terms (share, fee, who carries the fee, what is charged) frozen when the entry starts waiting for payment, and where its money went: the charge, a refund, the organizer's payout |
 *
 * `tournament_entries` gains `payment_due_at`: while an entry is
 * `pending_payment` it holds its place until then, and only then (a CHECK ties
 * the two), so a hold lapses by being read — the P86a rule.
 *
 * ## What the database holds
 *
 * 1. **One share per member of an entry** (`UNIQUE (entry_id, payer_user_id)`
 *    while the payer is known) and **one share per charge**
 *    (`UNIQUE (transaction_id)`), so a redelivered webhook pays nothing twice.
 * 2. **The terms add up**: what is charged is the share, plus the fee when the
 *    player carries it; a refund never exceeds the charge; the platform's fee
 *    is never refunded beyond itself.
 * 3. `fee_schedule` and `transactions` learn the `tournament_entry_fee` stream,
 *    `transactions` the `tournament_entry` type, and `tournament_audit` the two
 *    offline-money actions — the P75 rule: a CHECK built from `${list(X)}`
 *    never widens on a database created earlier, so each catalogue change is a
 *    migration.
 *
 * **Backward-compatible.** A new table, a nullable column and widened CHECKs;
 * the release before writes no `pending_payment` entry (it refused paid
 * divisions), so the new CHECK holds on every row it leaves. `down` refuses
 * while a ledger or fee row names the new stream or type — those are the
 * ledger, never edited.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  FEE_STREAMS,
  TOURNAMENT_AUDIT_ACTIONS,
  TOURNAMENT_FEE_PAYERS,
  TOURNAMENT_FEE_RAILS,
  TOURNAMENT_PAYMENT_STATES,
  TRANSACTION_TYPES,
} from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The catalogues before this migration, for `down`. */
const PRE_244C_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'tournament_entry_fee');
const PRE_244C_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'tournament_entry');
const NEW_AUDIT_ACTIONS: ReadonlySet<string> = new Set([
  'payment_marked_paid',
  'payment_refund_marked',
]);
const PRE_244C_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.has(action),
);

async function writeLedgerChecks(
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

export class TournamentPaidEntry1789014100000 implements MigrationInterface {
  name = 'TournamentPaidEntry1789014100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeLedgerChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);

    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);

    await queryRunner.query(`
      ALTER TABLE tournament_entries
        ADD COLUMN payment_due_at timestamptz,
        ADD CONSTRAINT tournament_entries_payment_due_check
          CHECK ((admission <> 'pending_payment' OR payment_due_at IS NOT NULL)
             AND (admission = 'pending_payment' OR payment_due_at IS NULL))
    `);
    await queryRunner.query(
      `CREATE INDEX tournament_entries_payment_due_idx ON tournament_entries (payment_due_at)
         WHERE payment_due_at IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE tournament_entry_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        entry_id uuid NOT NULL REFERENCES tournament_entries (id) ON DELETE CASCADE,
        tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
        payer_user_id uuid,
        rail text NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        share_minor bigint NOT NULL,
        fee_minor bigint NOT NULL,
        fee_payer text NOT NULL,
        fee_schedule_id uuid,
        amount_minor bigint NOT NULL,
        currency text NOT NULL,
        attempts int NOT NULL DEFAULT 0,
        transaction_id uuid,
        reference text,
        verified_by uuid,
        paid_at timestamptz,
        closed_at timestamptz,
        refund_minor bigint NOT NULL DEFAULT 0,
        fee_refunded_minor bigint NOT NULL DEFAULT 0,
        refund_transaction_id uuid,
        payout_transaction_id uuid,
        paid_out_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tournament_entry_payments_rail_check CHECK (rail IN (${list(TOURNAMENT_FEE_RAILS)})),
        CONSTRAINT tournament_entry_payments_status_check
          CHECK (status IN (${list(TOURNAMENT_PAYMENT_STATES)})),
        CONSTRAINT tournament_entry_payments_fee_payer_check
          CHECK (fee_payer IN (${list(TOURNAMENT_FEE_PAYERS)})),
        CONSTRAINT tournament_entry_payments_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT tournament_entry_payments_terms_check CHECK (
          share_minor > 0 AND fee_minor >= 0
          AND amount_minor = share_minor + CASE WHEN fee_payer = 'participant' THEN fee_minor ELSE 0 END),
        CONSTRAINT tournament_entry_payments_refund_check CHECK (
          refund_minor >= 0 AND refund_minor <= amount_minor
          AND fee_refunded_minor >= 0 AND fee_refunded_minor <= fee_minor),
        CONSTRAINT tournament_entry_payments_attempts_check CHECK (attempts >= 0),
        CONSTRAINT tournament_entry_payments_reference_check CHECK (char_length(reference) <= 500),
        CONSTRAINT tournament_entry_payments_paid_check
          CHECK (status IN ('pending', 'failed') OR paid_at IS NOT NULL),
        CONSTRAINT tournament_entry_payments_transaction_key UNIQUE (transaction_id)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_entry_payments_payer_key
         ON tournament_entry_payments (entry_id, payer_user_id) WHERE payer_user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_entry_payments_tournament_idx
         ON tournament_entry_payments (tournament_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_entry_payments_payer_idx ON tournament_entry_payments (payer_user_id)`,
    );
    await queryRunner.query(`
      CREATE TABLE tournament_entry_payment_attempts (
        transaction_id uuid PRIMARY KEY,
        payment_id uuid NOT NULL REFERENCES tournament_entry_payments (id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX tournament_entry_payment_attempts_payment_idx
         ON tournament_entry_payment_attempts (payment_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'tournament_entry_fee')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'tournament_entry_fee' OR type = 'tournament_entry') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: tournament_entry_fee or tournament_entry rows exist.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_entry_payment_attempts`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_entry_payments`);
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_entries_payment_due_idx`);
    // A `pending_payment` entry could not exist before this migration.
    await queryRunner.query(
      `UPDATE tournament_entries SET admission = 'withdrawn' WHERE admission = 'pending_payment'`,
    );
    await queryRunner.query(`
      ALTER TABLE tournament_entries
        DROP CONSTRAINT IF EXISTS tournament_entries_payment_due_check,
        DROP COLUMN IF EXISTS payment_due_at
    `);
    // The audit log is append-only; a row with a newer action keeps the wider CHECK.
    const audit = (await queryRunner.query(
      `SELECT count(*) AS n FROM tournament_audit
        WHERE action IN ('payment_marked_paid', 'payment_refund_marked')`,
    )) as { n: string }[];
    if (Number(audit[0]?.n ?? 0) === 0) {
      await queryRunner.query(`
        ALTER TABLE tournament_audit
          DROP CONSTRAINT tournament_audit_action_check,
          ADD CONSTRAINT tournament_audit_action_check
            CHECK (action IN (${list(PRE_244C_AUDIT_ACTIONS)}))
      `);
    }
    await writeLedgerChecks(queryRunner, PRE_244C_STREAMS, PRE_244C_TYPES);
  }
}
