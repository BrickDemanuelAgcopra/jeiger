/**
 * The `event_rsvp_settings` columns TASK-173/174/175 added, for a suite that
 * hand-lists its migrations (rsvp, tickets).
 *
 * `RsvpSettingsRow` declares `allow_maybe` … `guest_uploads_enabled` since
 * TASK-173, so a suite built from the P48/P86 migrations alone failed every
 * read and write of the settings row with 42703 — found by full run
 * 45028008687, red since those tasks because a push never runs integration.
 * This applies the real migrations, in order, rather than copying their SQL.
 *
 * `CreateMeetupGuests` creates `event_guests` with a foreign key to `events`,
 * which these suites do not build (they borrow no event table). A one-column
 * `events` stands in for it, created only when the suite has none; nothing in
 * these suites writes `event_guests`.
 */

import type { QueryRunner } from 'typeorm';

import { CreateOrganizerBroadcasts1789007700000 } from '../../../src/migrations/1789007700000-CreateOrganizerBroadcasts.js';
import { CreateMeetupGuests1789012530000 } from '../../../src/migrations/1789012530000-CreateMeetupGuests.js';
import { MeetupInvitations1789012540000 } from '../../../src/migrations/1789012540000-MeetupInvitations.js';
import { MeetupGuestUploads1789012550000 } from '../../../src/migrations/1789012550000-MeetupGuestUploads.js';

export async function applyMeetupRsvpColumns(runner: QueryRunner): Promise<void> {
  await runner.query(`CREATE TABLE IF NOT EXISTS events (id uuid PRIMARY KEY)`);
  if ((await runner.query(`SELECT to_regclass('organizer_broadcasts') AS t`))[0]?.t === null) {
    await new CreateOrganizerBroadcasts1789007700000().up(runner);
  }
  await new CreateMeetupGuests1789012530000().up(runner);
  await new MeetupInvitations1789012540000().up(runner);
  await new MeetupGuestUploads1789012550000().up(runner);
}
