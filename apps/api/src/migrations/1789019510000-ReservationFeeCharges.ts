/**
 * A venue's decisions about reservation fees (TASK-330 · `RST-8`, PRD §12
 * q1518).
 *
 * `reservation_fee_charges` is one row per decision a staff member made about
 * the fee a reservation's policy fixed: charge it (in full or in part) or
 * waive it, with a reason and who decided. A charge that failed is kept beside
 * the decision that followed it. **A reservation has one standing answer**: the
 * partial unique index admits a single row that is `succeeded`, `pending` or
 * `waived`, so two presses cannot charge a guest twice.
 *
 * No foreign key to `reservations`: it is the same module's table, but
 * `AUTH-6` erases a guest's reservations and the record of what a venue
 * charged — and what the platform kept — outlives them, as the ledger row does.
 */

import { RESERVATION_FEE_DECISIONS, RESERVATION_FEE_STATUSES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class ReservationFeeCharges1789019510000 implements MigrationInterface {
  name = 'ReservationFeeCharges1789019510000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE reservation_fee_charges (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        reservation_id        uuid NOT NULL,
        business_id           uuid NOT NULL,
        decided_by            uuid NOT NULL,
        decision              text NOT NULL,
        status                text NOT NULL,
        amount_minor          integer NOT NULL,
        platform_fee_minor    integer NOT NULL DEFAULT 0,
        fee_schedule_id       uuid,
        currency              text NOT NULL,
        reason                text NOT NULL,
        transaction_id        uuid,
        payout_transaction_id uuid,
        paid_out_at           timestamptz,
        failure_code          text,
        created_at            timestamptz NOT NULL DEFAULT now(),
        updated_at            timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reservation_fee_charges_decision_check
          CHECK (decision IN (${list(RESERVATION_FEE_DECISIONS)})),
        CONSTRAINT reservation_fee_charges_status_check
          CHECK (status IN (${list(RESERVATION_FEE_STATUSES)})),
        CONSTRAINT reservation_fee_charges_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
        CONSTRAINT reservation_fee_charges_reason_check
          CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
        -- A waiver moves no money; a charge is for something, and the platform's
        -- share is never more than the charge.
        CONSTRAINT reservation_fee_charges_amount_check
          CHECK ((decision = 'waive' AND amount_minor = 0 AND platform_fee_minor = 0)
              OR (decision = 'charge' AND amount_minor > 0
                  AND platform_fee_minor BETWEEN 0 AND amount_minor)),
        CONSTRAINT reservation_fee_charges_waived_check
          CHECK ((status = 'waived') = (decision = 'waive'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX reservation_fee_charges_settled_unique
        ON reservation_fee_charges (reservation_id)
        WHERE status IN ('succeeded', 'pending', 'waived')
    `);
    await queryRunner.query(
      `CREATE INDEX reservation_fee_charges_reservation_idx
         ON reservation_fee_charges (reservation_id, created_at DESC)`,
    );
    // The reconcile's read: charges the bank has not answered, and shares not yet sent.
    await queryRunner.query(`
      CREATE INDEX reservation_fee_charges_open_idx
        ON reservation_fee_charges (updated_at)
        WHERE status = 'pending' OR (status = 'succeeded' AND paid_out_at IS NULL)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT count(*)::int AS rows FROM reservation_fee_charges`,
    )) as { rows: number }[];
    if ((rows[0]?.rows ?? 0) > 0) {
      throw new Error(
        'reservation_fee_charges holds decisions about money that moved; it is not dropped.',
      );
    }
    await queryRunner.query(`DROP TABLE reservation_fee_charges`);
  }
}
