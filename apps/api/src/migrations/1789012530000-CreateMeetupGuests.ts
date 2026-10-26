/**
 * TASK-173 · `RSVP-6`–`RSVP-9`: a Meetup Event's RSVP guests and its
 * Meetup-only settings (PRD §12 q1260, q1262, q1264, q1274–q1276; PDD §8.13).
 *
 * `event_guests` holds share-link visitors and signed-in people who answered a
 * Meetup — never its cost-share participants, who are mirrored on read from
 * `event_participants` (q1274: a copy would be a second truth). The
 * invariants, each something the database holds:
 *
 *  1. `status` is one of `MEETUP_GUEST_STATUSES` (the watched `${list(X)}` form).
 *  2. A guest is somebody: an account, or a sealed email with its blind index.
 *  3. One row per account per event, and one per email per event — two
 *     partial unique indexes, because either may be null.
 *  4. +1s are never negative.
 *  5. A guest pass, when there is one, is a SHA-256 (64 hex) with an expiry.
 *
 * `user_id` names `users` without a foreign key, as `rsvps.user_id` does. The
 * rows go with their event. The settings columns default to the behaviour the
 * kinds that already take RSVPs have (Maybe on, no approval…), so every
 * existing `event_rsvp_settings` row means what it meant. Purely additive.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MEETUP_GUEST_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateMeetupGuests1789012530000 implements MigrationInterface {
  name = 'CreateMeetupGuests1789012530000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_guests (
        id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id         uuid        NOT NULL REFERENCES events (id) ON DELETE CASCADE,
        user_id          uuid        NULL,
        name             text        NOT NULL,
        email_encrypted  bytea       NULL,
        email_index      text        NULL,
        status           text        NOT NULL,
        plus_ones        int         NOT NULL DEFAULT 0,
        plus_one_names   text[]      NOT NULL DEFAULT '{}',
        answers_json     jsonb       NOT NULL DEFAULT '[]'::jsonb,
        first_rsvp_at    timestamptz NOT NULL DEFAULT now(),
        answered_at      timestamptz NOT NULL DEFAULT now(),
        approved_by      uuid        NULL,
        pass_hash        text        NULL,
        pass_expires_at  timestamptz NULL,
        created_at       timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT event_guests_status_check CHECK (status IN (${list(MEETUP_GUEST_STATUSES)})),
        CONSTRAINT event_guests_identity_check
          CHECK (user_id IS NOT NULL OR (email_encrypted IS NOT NULL AND email_index IS NOT NULL)),
        CONSTRAINT event_guests_plus_ones_check CHECK (plus_ones >= 0),
        CONSTRAINT event_guests_pass_check CHECK (
          (pass_hash IS NULL) = (pass_expires_at IS NULL)
          AND (pass_hash IS NULL OR pass_hash ~ '^[0-9a-f]{64}$')
        )
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_guests_event_user_unique ON event_guests (event_id, user_id)
         WHERE user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_guests_event_email_unique ON event_guests (event_id, email_index)
         WHERE email_index IS NOT NULL`,
    );
    // The waitlist, first come first served; and an account's guest rows for erasure.
    await queryRunner.query(
      `CREATE INDEX event_guests_waitlist_idx ON event_guests (event_id, first_rsvp_at)
         WHERE status = 'waitlist'`,
    );
    await queryRunner.query(
      `CREATE INDEX event_guests_user_idx ON event_guests (user_id) WHERE user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_guests_pass_unique ON event_guests (pass_hash)
         WHERE pass_hash IS NOT NULL`,
    );

    await queryRunner.query(`
      ALTER TABLE event_rsvp_settings
        ADD COLUMN allow_maybe              boolean NOT NULL DEFAULT true,
        ADD COLUMN approval_required        boolean NOT NULL DEFAULT false,
        ADD COLUMN plus_one_names_required  boolean NOT NULL DEFAULT false,
        ADD COLUMN share_link_rsvp          boolean NOT NULL DEFAULT true,
        ADD COLUMN hide_guest_list          boolean NOT NULL DEFAULT false,
        ADD COLUMN hide_guest_count         boolean NOT NULL DEFAULT false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_rsvp_settings
        DROP COLUMN IF EXISTS allow_maybe,
        DROP COLUMN IF EXISTS approval_required,
        DROP COLUMN IF EXISTS plus_one_names_required,
        DROP COLUMN IF EXISTS share_link_rsvp,
        DROP COLUMN IF EXISTS hide_guest_list,
        DROP COLUMN IF EXISTS hide_guest_count
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS event_guests`);
  }
}
