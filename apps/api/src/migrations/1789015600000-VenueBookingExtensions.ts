/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, q1431, ADR-181 §5).
 *
 * `venue_booking_extensions`: one row per extension of a booking — how many
 * minutes, the end before and after, who pressed it (the organizer or the
 * venue, never a person: the row holds nothing about anybody), and what it did
 * to the court payment (`added` to a payment still due, `owed` beside one
 * already paid, `none` when unpriced) with the amount and its currency.
 *
 * The extension itself is written elsewhere, in one transaction under the
 * venue lock: `venue_bookings.slot_end` moves, and the booking's
 * `venue_cell_holds` rows are lengthened in place, so the existing exclusion
 * constraint refuses an overlap. This table is the record of it — it also lets
 * the event's own end be told apart from a booking that runs longer.
 *
 * Keyed by the booking alone (cascade), so the suites that hand-list the
 * booking migrations can apply it.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 * A booking extended before a rollback keeps its longer slot and cell holds,
 * and the older release withdraws it (as a moved slot) the next time its event
 * is edited.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_EXTENSION_MINUTES_MAX,
  VENUE_EXTENSION_PARTIES,
  VENUE_EXTENSION_PAYMENTS,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueBookingExtensions1789015600000 implements MigrationInterface {
  name = 'VenueBookingExtensions1789015600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_extensions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         minutes smallint NOT NULL,
         previous_end timestamptz NOT NULL,
         new_end timestamptz NOT NULL,
         by_party text NOT NULL,
         payment text NOT NULL,
         amount_minor bigint,
         currency char(3),
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_booking_extensions_minutes_check
           CHECK (minutes BETWEEN 1 AND ${VENUE_EXTENSION_MINUTES_MAX}),
         CONSTRAINT venue_booking_extensions_end_check
           CHECK (new_end = previous_end + make_interval(mins => minutes)),
         CONSTRAINT venue_booking_extensions_by_party_check
           CHECK (by_party IN (${list(VENUE_EXTENSION_PARTIES)})),
         CONSTRAINT venue_booking_extensions_payment_check
           CHECK (payment IN (${list(VENUE_EXTENSION_PAYMENTS)})),
         CONSTRAINT venue_booking_extensions_amount_check
           CHECK ((payment = 'none') = (amount_minor IS NULL)
                  AND (amount_minor IS NULL) = (currency IS NULL)
                  AND COALESCE(amount_minor, 0) >= 0)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_extensions_booking_idx
         ON venue_booking_extensions (booking_id, created_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_extensions`);
  }
}
