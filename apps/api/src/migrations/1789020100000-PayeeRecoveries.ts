/**
 * Money to take back from a payee after they were paid (TASK-340 · `MON-6`,
 * PRD §12 q467, q484).
 *
 * - **`payee_recoveries`** — one debt: which payee, how much, for which lost
 *   charge and which payout that had paid them. `UNIQUE (charge, payout)`
 *   makes a redelivered dispute open it once. `recovered_minor` only grows and
 *   never passes the amount.
 * - **`payee_recovery_entries`** — append-only: each part that came back, as a
 *   transfer reversal or as an offset against a later payout. `UNIQUE
 *   (recovery, kind, reference)` makes a retried payout take its offset once.
 *
 * - **`payee_recovery_decisions`** — what each payout was told to hold back,
 *   once, so its retry sends the same amount.
 *
 * No foreign key onto `transactions`: the ledger is reset per test by many
 * suites.
 */

import {
  PAYEE_RECOVERY_ENTRY_KINDS,
  PAYEE_RECOVERY_REASONS,
  PAYEE_RECOVERY_STATUSES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class PayeeRecoveries1789020100000 implements MigrationInterface {
  name = 'PayeeRecoveries1789020100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE payee_recoveries (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        payee_id              uuid NOT NULL,
        currency              char(3) NOT NULL,
        reason                text NOT NULL,
        amount_minor          bigint NOT NULL,
        recovered_minor       bigint NOT NULL DEFAULT 0,
        status                text NOT NULL DEFAULT 'open',
        charge_transaction_id uuid NOT NULL,
        payout_transaction_id uuid NOT NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payee_recoveries_reason_check CHECK (reason IN (${list(PAYEE_RECOVERY_REASONS)})),
        CONSTRAINT payee_recoveries_status_check
          CHECK (status IN (${list(PAYEE_RECOVERY_STATUSES)})),
        CONSTRAINT payee_recoveries_amount_check
          CHECK (amount_minor > 0 AND recovered_minor >= 0 AND recovered_minor <= amount_minor),
        -- Recovered in full is what "recovered" means, and nothing else is.
        CONSTRAINT payee_recoveries_done_check
          CHECK ((status = 'recovered') = (recovered_minor = amount_minor)),
        CONSTRAINT payee_recoveries_once UNIQUE (charge_transaction_id, payout_transaction_id)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX payee_recoveries_open_idx ON payee_recoveries (payee_id, currency, created_at)
        WHERE status = 'open'`,
    );
    await queryRunner.query(`
      CREATE TABLE payee_recovery_entries (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        recovery_id  uuid NOT NULL REFERENCES payee_recoveries (id),
        kind         text NOT NULL,
        amount_minor bigint NOT NULL,
        reference    text NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payee_recovery_entries_kind_check
          CHECK (kind IN (${list(PAYEE_RECOVERY_ENTRY_KINDS)})),
        CONSTRAINT payee_recovery_entries_amount_check CHECK (amount_minor > 0),
        CONSTRAINT payee_recovery_entries_once UNIQUE (recovery_id, kind, reference)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX payee_recovery_entries_reference_idx ON payee_recovery_entries (reference)`,
    );
    // One row per payout that was asked what to hold back, **whatever the
    // answer**: a retried payout must send the amount its first attempt was
    // going to, including when that was "hold back nothing".
    await queryRunner.query(`
      CREATE TABLE payee_recovery_decisions (
        payout_transaction_id uuid PRIMARY KEY,
        deducted_minor        bigint NOT NULL,
        decided_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payee_recovery_decisions_amount_check CHECK (deducted_minor >= 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE payee_recovery_decisions`);
    await queryRunner.query(`DROP TABLE payee_recovery_entries`);
    await queryRunner.query(`DROP TABLE payee_recoveries`);
  }
}
