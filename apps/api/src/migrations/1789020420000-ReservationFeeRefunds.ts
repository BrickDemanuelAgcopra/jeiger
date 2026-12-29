/**
 * Giving a charged reservation fee back (TASK-330 · `RST-8`; TASK-340 ·
 * `MON-6`).
 *
 * `reservation_fee_refunds` is one row per time a staff member asked for a
 * charged fee to be refunded: who, why, and what the provider answered. A
 * refund is always the whole charge (how a part refund divides between the
 * venue and the platform is undecided, PRD §12 q1523). **A charge has one
 * standing refund**: the partial unique index admits a single row that is
 * `succeeded` or `pending`, so two presses cannot refund a guest twice. A
 * `failed` one is kept beside the try that followed it.
 *
 * A table of its own rather than columns on `reservation_fee_charges`: the
 * release before this one reads and writes that table and learns nothing new,
 * so a rollback is safe, and a refund that could not be made stays on record.
 * No foreign key, for the reason the charges table has none (`AUTH-6`).
 */

import { RESERVATION_FEE_REFUND_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class ReservationFeeRefunds1789020420000 implements MigrationInterface {
  name = 'ReservationFeeRefunds1789020420000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE reservation_fee_refunds (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        charge_id             uuid NOT NULL,
        reservation_id        uuid NOT NULL,
        business_id           uuid NOT NULL,
        refunded_by           uuid NOT NULL,
        status                text NOT NULL,
        amount_minor          integer NOT NULL,
        currency              text NOT NULL,
        reason                text NOT NULL,
        refund_transaction_id uuid,
        failure_code          text,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_fee_refunds_status_check
          CHECK (status IN (${list(RESERVATION_FEE_REFUND_STATUSES)})),
        CONSTRAINT reservation_fee_refunds_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT reservation_fee_refunds_reason_check
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        CONSTRAINT reservation_fee_refunds_amount_check CHECK (amount_minor > 0)
      )
    `);
    // The statuses are written literally: an index predicate is not a watched catalogue.
    await queryRunner.query(`
      CREATE UNIQUE INDEX reservation_fee_refunds_standing_unique
        ON reservation_fee_refunds (charge_id)
        WHERE status IN ('succeeded', 'pending')
    `);
    await queryRunner.query(
      `CREATE INDEX reservation_fee_refunds_reservation_idx
         ON reservation_fee_refunds (reservation_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS rows FROM reservation_fee_refunds`,
    )) as { rows: number }[];
    if ((rows[0]?.rows ?? 0) > 0) {
      throw new Error(
        'reservation_fee_refunds holds decisions about money that moved; it is not dropped.',
      );
    }
    await queryRunner.query(`DROP TABLE reservation_fee_refunds`);
  }
}
