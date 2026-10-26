/**
 * TASK-174 · `NOT-3`, `NOT-4`: a Meetup's emailed invitees, its reminders
 * switch, and the two Meetup broadcast audiences (PRD §12 q1277–q1281; PDD
 * §8.13). Purely additive, so the release before it runs unchanged against it.
 *
 *  1. `event_guests.source` — how a guest came: `share_link` (proved an email
 *     on the page), `in_app` (signed in), or `email` (a host invited them).
 *     Back-filled from `user_id` for the rows TASK-173 wrote.
 *  2. `invited_by`, `invited_at`, `last_sent_at` — who asked an emailed guest,
 *     when, and when the invitation last went out (the hosts' list shows it).
 *  3. `invite_token_encrypted` — the invitation link's token, sealed through
 *     `CREDENTIAL_VAULT` (q1277): the hosts copy the same link and the
 *     reminders carry it. Its SHA-256 is the guest's `pass_hash`, which is
 *     what matches; this column is only ever opened to show the link again.
 *  4. `event_rsvp_settings.reminders_enabled` — the per-event switch (q1280).
 *  5. `organizer_broadcasts_audience_kind_check` rebuilt from the catalogue,
 *     which gains `declined` and `invited` (q1281).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BROADCAST_AUDIENCE_KINDS } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The sources a stored guest has; a mirrored participant is never stored. */
const STORED_SOURCES = ['share_link', 'in_app', 'email'] as const;

/** The audiences before this migration, for `down()`. */
const PRE_TASK174_AUDIENCE_KINDS = BROADCAST_AUDIENCE_KINDS.filter(
  (kind) => kind !== 'declined' && kind !== 'invited',
);

export class MeetupInvitations1789012540000 implements MigrationInterface {
  name = 'MeetupInvitations1789012540000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_guests
        ADD COLUMN source                 text        NULL,
        ADD COLUMN invited_by             uuid        NULL,
        ADD COLUMN invited_at             timestamptz NULL,
        ADD COLUMN invite_token_encrypted bytea       NULL,
        ADD COLUMN last_sent_at           timestamptz NULL
    `);
    await queryRunner.query(
      `UPDATE event_guests SET source = CASE WHEN user_id IS NULL THEN 'share_link' ELSE 'in_app' END`,
    );
    await queryRunner.query(`
      ALTER TABLE event_guests
        ALTER COLUMN source SET DEFAULT 'share_link',
        ALTER COLUMN source SET NOT NULL,
        ADD CONSTRAINT event_guests_source_check CHECK (source IN (${list(STORED_SOURCES)})),
        ADD CONSTRAINT event_guests_invited_check
          CHECK ((source = 'email') = (invited_at IS NOT NULL))
    `);
    await queryRunner.query(
      `COMMENT ON COLUMN event_guests.invite_token_encrypted IS ` +
        `'An emailed guest''s invitation-link token, sealed (CREDENTIAL_VAULT). pass_hash is its SHA-256.'`,
    );
    await queryRunner.query(
      `ALTER TABLE event_rsvp_settings ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_audience_kind_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_audience_kind_check ` +
        `CHECK (audience_kind IN (${list(BROADCAST_AUDIENCE_KINDS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM organizer_broadcasts WHERE audience_kind IN ('declined', 'invited')`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts DROP CONSTRAINT organizer_broadcasts_audience_kind_check`,
    );
    await queryRunner.query(
      `ALTER TABLE organizer_broadcasts ADD CONSTRAINT organizer_broadcasts_audience_kind_check ` +
        `CHECK (audience_kind IN (${list(PRE_TASK174_AUDIENCE_KINDS)}))`,
    );
    await queryRunner.query(`ALTER TABLE event_rsvp_settings DROP COLUMN reminders_enabled`);
    // Emailed guests exist only through this migration's columns.
    await queryRunner.query(`DELETE FROM event_guests WHERE source = 'email'`);
    await queryRunner.query(`
      ALTER TABLE event_guests
        DROP CONSTRAINT event_guests_invited_check,
        DROP CONSTRAINT event_guests_source_check,
        DROP COLUMN last_sent_at,
        DROP COLUMN invite_token_encrypted,
        DROP COLUMN invited_at,
        DROP COLUMN invited_by,
        DROP COLUMN source
    `);
  }
}
