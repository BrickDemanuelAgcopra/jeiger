/**
 * The lane waitlist — TASK-243n (`RST-6`; PRD §12 q1460–q1464, ADR-181 §5).
 *
 * `venue_waitlist_entries`: one row per event that waited for a full slot at a
 * venue — the slot and the type it asked for, how many units, when it joined,
 * and where it is (`VENUE_WAITLIST_STATUSES`). While `offered`, the row names
 * the hold booking the platform made for it (`offered_booking_id`) and when the
 * offer lapses (`offer_expires_at`). An event is in at most one live line
 * (`waiting` or `offered`) — the partial unique index, written literally and
 * pinned by a test like every other catalogue in an index predicate.
 *
 * About an event and a venue, never a person: the organizer is read through
 * the event, so the row needs no erasure contributor. Keyed to the booking it
 * offered (set null if that row ever goes), so the suites that hand-list the
 * booking migrations can apply it.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 * An offer made before a rollback is an ordinary hold to the older release and
 * lapses as one.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_WAITLIST_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueWaitlist1789016200000 implements MigrationInterface {
  name = 'VenueWaitlist1789016200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_waitlist_entries (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         event_id uuid NOT NULL,
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         slot_start timestamptz NOT NULL,
         slot_end timestamptz NOT NULL,
         units_requested smallint NOT NULL,
         status text NOT NULL DEFAULT 'waiting',
         joined_at timestamptz NOT NULL DEFAULT now(),
         offered_booking_id uuid REFERENCES venue_bookings (id) ON DELETE SET NULL,
         offered_at timestamptz,
         offer_expires_at timestamptz,
         ended_at timestamptz,
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_waitlist_entries_status_check
           CHECK (status IN (${list(VENUE_WAITLIST_STATUSES)})),
         CONSTRAINT venue_waitlist_entries_slot_check CHECK (slot_end > slot_start),
         CONSTRAINT venue_waitlist_entries_units_check CHECK (units_requested >= 1),
         CONSTRAINT venue_waitlist_entries_offer_check
           CHECK ((status = 'offered') = (offer_expires_at IS NOT NULL)
                  AND (offer_expires_at IS NULL OR offered_at IS NOT NULL)),
         CONSTRAINT venue_waitlist_entries_ended_check
           CHECK ((status IN ('waiting', 'offered')) = (ended_at IS NULL))
       )`,
    );
    // One live entry per event: waiting or offered (`LIVE_VENUE_WAITLIST_STATUSES`).
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_waitlist_entries_live_key
         ON venue_waitlist_entries (event_id) WHERE status IN ('waiting', 'offered')`,
    );
    // The line at a venue, in the order `venueWaitlistLine` reads it.
    await queryRunner.query(
      `CREATE INDEX venue_waitlist_entries_line_idx
         ON venue_waitlist_entries (business_id, joined_at, id) WHERE status IN ('waiting', 'offered')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_waitlist_entries`);
  }
}
