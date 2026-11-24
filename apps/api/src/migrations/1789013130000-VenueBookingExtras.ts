/**
 * Extras taken with a booking — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * One row per extra a booking took, its terms copied when taken (name, charge,
 * price, quantity and the `items` of the stock it uses), so a later edit or a
 * deleted extra moves neither the payment nor the count. A row is in use while
 * its booking stands (`accepted`, or `held` before its deadline) and over the
 * booking's slot; stock is checked by peak concurrent use under the venue
 * advisory lock (ADR-052). `extra_id` carries no foreign key: the line outlives
 * the extra, and the suites that hand-list the booking migrations can apply this
 * one without the offer tables.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_EXTRA_CHARGES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueBookingExtras1789013130000 implements MigrationInterface {
  name = 'VenueBookingExtras1789013130000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_extras (
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         extra_id uuid NOT NULL,
         business_id uuid NOT NULL,
         position smallint NOT NULL,
         name text NOT NULL,
         charge text NOT NULL,
         unit_price_minor bigint NOT NULL,
         quantity smallint NOT NULL,
         items smallint NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (booking_id, extra_id),
         CONSTRAINT venue_booking_extras_charge_check CHECK (charge IN (${list(VENUE_EXTRA_CHARGES)})),
         CONSTRAINT venue_booking_extras_amount_check
           CHECK (unit_price_minor >= 0 AND quantity >= 1 AND items >= 1)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_extras_extra_idx ON venue_booking_extras (business_id, extra_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_extras`);
  }
}
