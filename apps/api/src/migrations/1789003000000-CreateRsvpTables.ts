/**
 * `event_rsvp_settings` and `rsvps` — P48 · TASK-048 (`RSVP-1`; PDD §4 `rsvp`,
 * §5.1 `rsvps`; ADR-056).
 *
 * PDD §5.1 names `rsvps` and gives it no columns. ADR-056 records the shape:
 * settings keyed by event (capacity, window, guest limit, questions), and one
 * RSVP per person per event with its status, guests and answers.
 *
 * ## Six properties the database holds
 *
 * 1. **A status is a catalogue value**, written from `RSVP_STATUSES`.
 * 2. **One RSVP per person per event** — a unique index, so a double-tapped Yes
 *    is one row, and "change of mind" is an update.
 * 3. **Guests are never negative, and only a Yes or Maybe brings any** — a
 *    cancelled or removed RSVP with three guests would be three ghosts in a
 *    headcount somebody writes by hand one day.
 * 4. **A window runs forwards**: `closes_at > opens_at`.
 * 5. **Capacity is at least one**, or null; **`max_guests` is not negative.**
 * 6. **`questions_json` is an array.**
 *
 * ## What the database does *not* hold
 *
 * Capacity against the headcount: a sum across rows, which `RsvpStore.lockEvent`
 * serialises with a transaction-scoped advisory lock (the `CreateVenueBookings`
 * arrangement). No foreign key reaches `events` or `users` (module boundaries).
 *
 * ## Templates
 *
 * `events.rsvp_confirmed`, `events.reminder`, `events.updated` and
 * `events.cancelled` gain their copy in a database migrated before this prompt,
 * through `fillTemplatePlaceholders` — which touches a row only while it is
 * still the seeder's untouched placeholder.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { RSVP_STATUSES } from '@jeiger/contracts';

import { fillTemplatePlaceholders } from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const RSVP_TEMPLATE_KEYS = [
  'events.rsvp_confirmed',
  'events.reminder',
  'events.updated',
  'events.cancelled',
] as const;

export class CreateRsvpTables1789003000000 implements MigrationInterface {
  name = 'CreateRsvpTables1789003000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_rsvp_settings (
        event_id        uuid        PRIMARY KEY,
        capacity        int         NULL,
        opens_at        timestamptz NOT NULL,
        closes_at       timestamptz NOT NULL,
        max_guests      int         NOT NULL DEFAULT 0,
        questions_json  jsonb       NOT NULL DEFAULT '[]'::jsonb,
        updated_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 4.
        CONSTRAINT event_rsvp_settings_window_check CHECK (closes_at > opens_at),
        -- Property 5.
        CONSTRAINT event_rsvp_settings_capacity_check CHECK (capacity IS NULL OR capacity >= 1),
        CONSTRAINT event_rsvp_settings_max_guests_check CHECK (max_guests >= 0),
        -- Property 6.
        CONSTRAINT event_rsvp_settings_questions_check CHECK (jsonb_typeof(questions_json) = 'array')
      )
    `);

    await queryRunner.query(`
      CREATE TABLE rsvps (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id        uuid        NOT NULL,
        group_id        uuid        NULL,
        user_id         uuid        NOT NULL,
        status          text        NOT NULL,
        guests          int         NOT NULL DEFAULT 0,
        answers_json    jsonb       NOT NULL DEFAULT '[]'::jsonb,
        responded_at    timestamptz NOT NULL DEFAULT now(),
        first_going_at  timestamptz NULL,
        added_by        uuid        NULL,
        removed_by      uuid        NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT rsvps_status_check CHECK (status IN (${list(RSVP_STATUSES)})),
        -- Property 3.
        CONSTRAINT rsvps_guests_check
          CHECK (guests >= 0 AND (guests = 0 OR status IN ('going', 'maybe'))),
        CONSTRAINT rsvps_answers_check CHECK (jsonb_typeof(answers_json) = 'array')
      )
    `);
    // Property 2.
    await queryRunner.query(
      `CREATE UNIQUE INDEX rsvps_event_user_unique ON rsvps (event_id, user_id)`,
    );
    // The calendar, `rsvp_count`, erasure and first-timers all start from the person.
    await queryRunner.query(`CREATE INDEX rsvps_user_idx ON rsvps (user_id)`);
    // The headcount under the lock.
    await queryRunner.query(
      `CREATE INDEX rsvps_event_going_idx ON rsvps (event_id) WHERE status = 'going'`,
    );
    await queryRunner.query(
      `CREATE INDEX rsvps_added_by_idx ON rsvps (added_by) WHERE added_by IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX rsvps_removed_by_idx ON rsvps (removed_by) WHERE removed_by IS NOT NULL`,
    );

    await fillTemplatePlaceholders(queryRunner, RSVP_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The copy stays: a template row is an administrator's to edit once filled,
    // and the release before this one simply never triggers it.
    await queryRunner.query(`DROP TABLE IF EXISTS rsvps`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_rsvp_settings`);
  }
}
