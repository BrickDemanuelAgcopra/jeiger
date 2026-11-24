/**
 * A venue's quote on a booking request — TASK-243e (`RST-4`, `RST-6`, `RST-7`;
 * PRD §12 q1350, ADR-181 §4).
 *
 * One row per quote sent; a new quote withdraws the standing one, so at most
 * one is `sent` or `accepted` per booking (the partial unique index). Lines and
 * the cancellation schedule are the venue's words, kept whole as JSON; the
 * total is stored beside them so the payment and the lists read one number.
 * Keyed by the booking alone, so the suites that hand-list the booking
 * migrations can apply it.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_QUOTE_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueBookingQuotes1789013140000 implements MigrationInterface {
  name = 'VenueBookingQuotes1789013140000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_quotes (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         status text NOT NULL DEFAULT 'sent',
         currency char(3) NOT NULL,
         lines jsonb NOT NULL,
         total_minor bigint NOT NULL,
         deposit_minor bigint NOT NULL,
         deposit_due_at timestamptz,
         balance_due_at timestamptz,
         final_headcount_at timestamptz,
         cancellation jsonb NOT NULL,
         expires_at timestamptz NOT NULL,
         note text,
         sent_by uuid,
         sent_at timestamptz NOT NULL DEFAULT now(),
         decided_by uuid,
         decided_at timestamptz,
         CONSTRAINT venue_booking_quotes_status_check CHECK (status IN (${list(VENUE_QUOTE_STATUSES)})),
         CONSTRAINT venue_booking_quotes_amount_check
           CHECK (total_minor >= 0 AND deposit_minor >= 0 AND deposit_minor <= total_minor),
         CONSTRAINT venue_booking_quotes_lines_check CHECK (jsonb_typeof(lines) = 'array'),
         CONSTRAINT venue_booking_quotes_cancellation_check
           CHECK (jsonb_typeof(cancellation) = 'array')
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_booking_quotes_standing_key ON venue_booking_quotes (booking_id)
         WHERE status IN ('sent', 'accepted')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_quotes`);
  }
}
