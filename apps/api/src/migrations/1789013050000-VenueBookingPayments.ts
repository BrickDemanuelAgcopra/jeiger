/**
 * The organizer's prepayment for courts — TASK-241d (`EVT-22`; PRD §12 q1348,
 * ADR-180 §5).
 *
 * One row per booking (`UNIQUE (booking_id)`), its terms fixed when it opens
 * (units, minutes, unit price, amount, currency, the cut-off), so a later price
 * edit cannot move money already owed. The charge is the commerce ledger's
 * `venue_booking` row (`transaction_id`); the venue's share leaves by a payout
 * after the slot (`payout_transaction_id`); a refund is its own ledger row.
 *
 * - `due` → `paid` | `void`; `paid` → `refunded`. A hold that lapses, or an
 *   accepted booking left unpaid past `due_at`, voids it.
 *
 * **Backward-compatible.** A new table; nothing reads it but this release.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_BOOKING_PAYMENT_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueBookingPayments1789013050000 implements MigrationInterface {
  name = 'VenueBookingPayments1789013050000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_payments (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         event_id uuid NOT NULL,
         business_id uuid NOT NULL,
         payer_user_id uuid,
         status text NOT NULL DEFAULT 'due',
         units smallint NOT NULL,
         duration_min integer NOT NULL,
         unit_price_minor bigint NOT NULL,
         amount_minor bigint NOT NULL,
         fee_minor bigint NOT NULL DEFAULT 0,
         fee_schedule_id uuid,
         currency char(3) NOT NULL,
         cancel_cutoff_hours smallint,
         slot_start timestamptz NOT NULL,
         slot_end timestamptz NOT NULL,
         due_at timestamptz NOT NULL,
         paid_at timestamptz,
         transaction_id uuid,
         refund_transaction_id uuid,
         payout_transaction_id uuid,
         paid_out_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_booking_payments_booking_key UNIQUE (booking_id),
         CONSTRAINT venue_booking_payments_status_check
           CHECK (status IN (${list(VENUE_BOOKING_PAYMENT_STATUSES)})),
         CONSTRAINT venue_booking_payments_amount_check
           CHECK (amount_minor >= 0 AND fee_minor >= 0 AND fee_minor <= amount_minor),
         CONSTRAINT venue_booking_payments_units_check CHECK (units >= 1 AND duration_min >= 1),
         CONSTRAINT venue_booking_payments_paid_check
           CHECK (status NOT IN ('paid', 'refunded') OR paid_at IS NOT NULL)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_payments_payout_idx ON venue_booking_payments (slot_end)
         WHERE status = 'paid' AND paid_out_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_payments_transaction_idx ON venue_booking_payments (transaction_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_payments_payer_idx ON venue_booking_payments (payer_user_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_payments`);
  }
}
