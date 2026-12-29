/**
 * Which charges a payout paid, and how much of it was for each (TASK-340 ·
 * `MON-6`, PRD §12 q484, q1523).
 *
 * A gift's and a voucher's payout are found from the ledger's own columns. A
 * settlement, an event's tickets and a campaign's donations pay several
 * charges with one transfer, and dues, a tournament entry and a court payment
 * are paid by modules whose rows `commerce` may not read. Each seller says, once
 * its transfer has gone, what the payout paid; the recovery of a lost or
 * returned charge reads only these lines.
 *
 * - One line per (payout, charge); the service keeps a payout's lines only when
 *   they add up to exactly what it sent, and says them once.
 * - Additive: the release before neither reads nor writes the table, so a
 *   rollback leaves it unused.
 *
 * No foreign key onto `transactions`: the ledger is reset per test by many
 * suites (the `payee_recoveries` rule).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PayoutChargeLines1789020410000 implements MigrationInterface {
  name = 'PayoutChargeLines1789020410000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE payout_charge_lines (
        payout_transaction_id uuid NOT NULL,
        charge_transaction_id uuid NOT NULL,
        paid_minor            bigint NOT NULL,
        created_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payout_charge_lines_pkey
          PRIMARY KEY (payout_transaction_id, charge_transaction_id),
        CONSTRAINT payout_charge_lines_paid_check CHECK (paid_minor > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX payout_charge_lines_charge_idx ON payout_charge_lines (charge_transaction_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE payout_charge_lines`);
  }
}
