/**
 * A venue booking that is a hold — TASK-241c (`EVT-22`; PRD §12 q1348,
 * ADR-180 §3).
 *
 * - Two statuses: `held` (an instant booking's courts, waiting for Send or the
 *   facility payment) and `expired` (a hold that lapsed). The status CHECK is
 *   re-created in the watched `${list(X)}` form, because a CHECK built from a
 *   live catalogue never widens on a long-lived database.
 * - `hold_expires_at`: a hold's deadline, required while `held`. A hold expires
 *   by being read; the write of `expired` follows on the next touch.
 * - `instant`: confirmed by instant booking rather than by the venue.
 * - `venue_bookings_active_event_key` gains `held`, so an event has one standing
 *   booking whether it is a hold, a request or an acceptance. Written literally:
 *   an index predicate is not a place the catalogue test watches.
 *
 * **Backward-compatible.** The CHECK only widens; two columns with defaults; the
 * index admits one more status. The release before never writes `held`, and a
 * `held` row it reads is one only this release's flag (`venue_instant_book`)
 * could have made.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_BOOKING_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueBookingHolds1789013030000 implements MigrationInterface {
  name = 'VenueBookingHolds1789013030000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_bookings
         ADD COLUMN hold_expires_at timestamptz,
         ADD COLUMN instant boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_bookings DROP CONSTRAINT IF EXISTS venue_bookings_status_check`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_bookings
         ADD CONSTRAINT venue_bookings_status_check
           CHECK (status IN (${list(VENUE_BOOKING_STATUSES)}))`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_bookings
         ADD CONSTRAINT venue_bookings_hold_check
           CHECK (status <> 'held' OR hold_expires_at IS NOT NULL)`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS venue_bookings_active_event_key`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_bookings_active_event_key
         ON venue_bookings (event_id)
         WHERE status IN ('requested', 'accepted', 'proposed_time', 'held')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS venue_bookings_active_event_key`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_bookings_active_event_key
         ON venue_bookings (event_id)
         WHERE status IN ('requested', 'accepted', 'proposed_time')`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_bookings
         DROP CONSTRAINT IF EXISTS venue_bookings_hold_check,
         DROP COLUMN IF EXISTS instant,
         DROP COLUMN IF EXISTS hold_expires_at`,
    );
  }
}
