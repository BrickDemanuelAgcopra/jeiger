/**
 * TASK-223 · `RSVP-3` for a Meetup's guests (PRD §12 q1343): the guest's
 * attendee QR and the hosts' check-in, on the `event_guests` row itself — the
 * P86a arrangement for `rsvps` (attendance is its own columns, never a guest
 * status). Purely additive: every column is nullable and nothing is backfilled,
 * so the release before reads and writes the table unchanged.
 *
 * What the database holds:
 *
 *  1. `qr_token_hash` is the SHA-256 of the guest's current code — the code
 *     itself is never stored — and unique per event while set, so a scan names
 *     at most one guest.
 *  2. `check_in_method` is one of `CHECK_IN_METHODS` (the watched `${list(X)}`
 *     form); a guest is checked in with `qr` or `manual`.
 *  3. A check-in is recorded whole: `checked_in_at` is set exactly when
 *     `check_in_method` is.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CHECK_IN_METHODS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class MeetupGuestCheckIns1789012800000 implements MigrationInterface {
  name = 'MeetupGuestCheckIns1789012800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE event_guests
         ADD COLUMN qr_token_hash text NULL,
         ADD COLUMN qr_issued_at timestamptz NULL,
         ADD COLUMN checked_in_at timestamptz NULL,
         ADD COLUMN checked_in_by uuid NULL,
         ADD COLUMN check_in_method text NULL`,
    );
    // Property 2.
    await queryRunner.query(
      `ALTER TABLE event_guests
         ADD CONSTRAINT event_guests_check_in_method_check
           CHECK (check_in_method IN (${list(CHECK_IN_METHODS)}))`,
    );
    // Property 3.
    await queryRunner.query(
      `ALTER TABLE event_guests
         ADD CONSTRAINT event_guests_check_in_recorded_check
           CHECK ((checked_in_at IS NULL) = (check_in_method IS NULL))`,
    );
    // Property 1.
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_guests_qr_token_hash_key
         ON event_guests (event_id, qr_token_hash)
         WHERE qr_token_hash IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS event_guests_qr_token_hash_key`);
    await queryRunner.query(
      `ALTER TABLE event_guests
         DROP CONSTRAINT IF EXISTS event_guests_check_in_recorded_check,
         DROP CONSTRAINT IF EXISTS event_guests_check_in_method_check,
         DROP COLUMN check_in_method,
         DROP COLUMN checked_in_by,
         DROP COLUMN checked_in_at,
         DROP COLUMN qr_issued_at,
         DROP COLUMN qr_token_hash`,
    );
  }
}
