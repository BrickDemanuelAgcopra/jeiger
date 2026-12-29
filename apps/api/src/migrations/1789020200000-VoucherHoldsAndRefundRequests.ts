/**
 * A hold on a voucher whose charge is disputed, and a buyer's ask for a refund
 * (TASK-338 · `PAY-4`, PRD §12 q467, q1522).
 *
 * - **`vouchers.hold`** — `dispute` while a card dispute on the voucher's
 *   charge is undecided, `charged_back` once it is lost, NULL otherwise. It is
 *   a column beside `status`, not a new status: the phone app already
 *   installed reads `status` against the list it was built with.
 *   `hold_dispute_id` names the provider's dispute and `held_at` when it
 *   opened.
 * - **`voucher_refund_requests`** — one row per ask. At most one is `open` per
 *   voucher; an administrator approves it (the voucher's ordinary refund) or
 *   declines it with a reason. The row holds no words of the buyer's and names
 *   nobody: the voucher does.
 *
 * Additive: the release before this one reads and writes `vouchers` without
 * the new columns, and never touches the new table.
 */

import { VOUCHER_HOLDS, VOUCHER_REFUND_REQUEST_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class VoucherHoldsAndRefundRequests1789020200000 implements MigrationInterface {
  name = 'VoucherHoldsAndRefundRequests1789020200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE vouchers
        ADD COLUMN hold            text,
        ADD COLUMN hold_dispute_id text,
        ADD COLUMN held_at         timestamptz,
        ADD CONSTRAINT vouchers_hold_check CHECK (hold IN (${list(VOUCHER_HOLDS)}))
    `);
    await queryRunner.query(
      `CREATE INDEX vouchers_hold_idx ON vouchers (created_at) WHERE hold IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE TABLE voucher_refund_requests (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        voucher_id    uuid NOT NULL REFERENCES vouchers (id),
        status        text NOT NULL DEFAULT 'open',
        amount_minor  bigint NOT NULL,
        decision_note text,
        decided_by    uuid,
        decided_at    timestamptz,
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT voucher_refund_requests_status_check
          CHECK (status IN (${list(VOUCHER_REFUND_REQUEST_STATUSES)})),
        CONSTRAINT voucher_refund_requests_amount_check CHECK (amount_minor >= 0),
        -- Open is exactly "not decided yet".
        CONSTRAINT voucher_refund_requests_decided_check
          CHECK ((status = 'open') = (decided_at IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX voucher_refund_requests_open_idx
         ON voucher_refund_requests (voucher_id) WHERE status = 'open'`,
    );
    await queryRunner.query(
      `CREATE INDEX voucher_refund_requests_voucher_idx
         ON voucher_refund_requests (voucher_id, created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE voucher_refund_requests`);
    await queryRunner.query(`DROP INDEX vouchers_hold_idx`);
    await queryRunner.query(`
      ALTER TABLE vouchers
        DROP CONSTRAINT vouchers_hold_check,
        DROP COLUMN held_at,
        DROP COLUMN hold_dispute_id,
        DROP COLUMN hold
    `);
  }
}
