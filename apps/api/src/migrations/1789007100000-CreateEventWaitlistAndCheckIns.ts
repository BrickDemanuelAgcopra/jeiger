/**
 * `event_waitlist_entries`, `event_check_ins` and the attendance columns on
 * `rsvps` — P86a · TASK-086a (`RSVP-2`, `RSVP-3`; feature map §14 rows 2 and 4;
 * ADR-103).
 *
 * ## Why two new tables and not two new RSVP statuses
 *
 * Somebody in a queue **has not RSVPed**: they have no answers and take no
 * place in the going headcount. Somebody who was checked in **did** RSVP, and
 * "said yes and did not turn up" has to stay sayable. So `RSVP_STATUSES` — read
 * by the capacity sum, the transition table and `rsvps_status_check` — does not
 * grow; the queue gets a table and attendance gets a column (PRD §12 q636).
 *
 * ## The properties the database holds
 *
 * 1. **Statuses, actions and methods are catalogue values**, written from the
 *    contracts arrays in the plain `col IN (${list(X)})` form — the only shape
 *    `check-catalogues.test.ts` watches, so folding one into a compound rule
 *    would leave that catalogue unwatched (the P85d finding). The two
 *    attendance CHECKs need no `IS NULL OR` for that reason: a CHECK passes on
 *    a `NULL` operand, so `attendance IN (…)` already admits "nobody has said".
 *    Where a rule genuinely is compound — the partial indexes' predicate, the
 *    `resolved_at` implication — the statuses are written **literally** and
 *    `rsvp-migration.test.ts` holds them to
 *    `ACTIVE_EVENT_WAITLIST_STATUSES`: a literal plus a failing test forces an
 *    explicit migration, where an interpolation would quietly give a fresh
 *    database one rule and every older one another (the P75 finding).
 * 2. **One live queue entry per person per event** — a *partial* unique index
 *    over the active statuses, so somebody whose offer lapsed may join again
 *    while a removed entry still sits in the table.
 * 3. **An offer has an instant and a deadline** — an implication, never an
 *    equivalence (the P82b rule): a `claimed` or `expired` entry also has both,
 *    and a CHECK written the other way round would refuse it.
 * 4. **A terminal entry has a `resolved_at`**, again as an implication.
 * 5. **An attendance answer comes with when and how** — `attendance IS NULL` is
 *    "nobody has said", so the three columns move together.
 * 6. **A QR hash is unique across the platform.** The scanner looks a token up
 *    *scoped to its event* (a real token under another id is a forged one,
 *    ADR-054), and this index is the second line: two RSVPs can never share a
 *    code however the mint is called.
 *
 * What the database does **not** hold is the held-place arithmetic — a sum
 * across two tables, which `RsvpStore.lockEvent` serialises (ADR-052's pattern).
 *
 * ## Templates
 *
 * `events.waitlist_promoted` was seeded as an empty, disabled placeholder at
 * P09 and gains its copy here; `events.waitlist_expired` is new to the
 * catalogue, so `db:seed` inserts its row and this fills it. Both go through
 * `fillTemplatePlaceholders`, which touches a row only while it is still
 * provably the seeder's own.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ATTENDANCE_STATUSES,
  CHECK_IN_ACTIONS,
  CHECK_IN_METHODS,
  EVENT_WAITLIST_STATUSES,
} from '@jeiger/contracts';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export const RSVP_WAITLIST_TEMPLATE_KEYS = [
  'events.waitlist_promoted',
  'events.waitlist_expired',
] as const;

export class CreateEventWaitlistAndCheckIns1789007100000 implements MigrationInterface {
  name = 'CreateEventWaitlistAndCheckIns1789007100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /*
     * ------------------------------------------------------------- RSVP-2
     */
    await queryRunner.query(`
      CREATE TABLE event_waitlist_entries (
        id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id           uuid        NOT NULL,
        group_id           uuid        NULL,
        user_id            uuid        NOT NULL,
        status             text        NOT NULL,
        guests             int         NOT NULL DEFAULT 0,
        priority           boolean     NOT NULL DEFAULT false,
        position_override  int         NULL,
        joined_at          timestamptz NOT NULL DEFAULT now(),
        offered_at         timestamptz NULL,
        claim_expires_at   timestamptz NULL,
        resolved_at        timestamptz NULL,
        removed_by         uuid        NULL,
        created_at         timestamptz NOT NULL DEFAULT now(),
        updated_at         timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_waitlist_entries_status_check
          CHECK (status IN (${list(EVENT_WAITLIST_STATUSES)})),
        CONSTRAINT event_waitlist_entries_guests_check CHECK (guests >= 0),
        CONSTRAINT event_waitlist_entries_position_check
          CHECK (position_override IS NULL OR position_override >= 1),
        -- Property 3: an implication. A claimed or expired entry has both too.
        CONSTRAINT event_waitlist_entries_offer_check
          CHECK (status <> 'offered' OR (offered_at IS NOT NULL AND claim_expires_at IS NOT NULL)),
        -- Property 4, also an implication. Literal, and pinned by
        -- rsvp-migration.test.ts to ACTIVE_EVENT_WAITLIST_STATUSES.
        -- (No backticks in here: one would end the template literal.)
        CONSTRAINT event_waitlist_entries_resolved_check
          CHECK (status IN ('waiting', 'offered') OR resolved_at IS NOT NULL)
      )
    `);

    // Property 2. Partial, so an expired or removed entry does not block a
    // person the queue would otherwise take back.
    await queryRunner.query(
      `CREATE UNIQUE INDEX event_waitlist_entries_live_unique
         ON event_waitlist_entries (event_id, user_id)
       WHERE status IN ('waiting', 'offered')`,
    );
    // The line, read under the event lock on every promotion pass.
    await queryRunner.query(
      `CREATE INDEX event_waitlist_entries_line_idx
         ON event_waitlist_entries (event_id)
       WHERE status IN ('waiting', 'offered')`,
    );
    // The lapsed-offer sweep, and settling an offer on any touch of the event.
    await queryRunner.query(
      `CREATE INDEX event_waitlist_entries_expiry_idx
         ON event_waitlist_entries (claim_expires_at)
       WHERE status = 'offered'`,
    );
    // Erasure, and "what am I queueing for".
    await queryRunner.query(
      `CREATE INDEX event_waitlist_entries_user_idx ON event_waitlist_entries (user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX event_waitlist_entries_removed_by_idx
         ON event_waitlist_entries (removed_by) WHERE removed_by IS NOT NULL`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE event_waitlist_entries IS
        'RSVP-2 (P86a): people queueing for a full event. Not an RSVP — no answers, no place in the going headcount — which is why this is a table and not an rsvps status.'`,
    );

    /*
     * -------------------------------------------- RSVP-2, the organizer's toggle
     */
    await queryRunner.query(
      `ALTER TABLE event_rsvp_settings
         ADD COLUMN waitlist_enabled boolean NOT NULL DEFAULT false`,
    );

    /*
     * ------------------------------------------------------------- RSVP-3
     */
    await queryRunner.query(`
      ALTER TABLE rsvps
        ADD COLUMN attendance        text        NULL,
        ADD COLUMN attendance_at     timestamptz NULL,
        ADD COLUMN attendance_method text        NULL,
        ADD COLUMN attendance_by     uuid        NULL,
        ADD COLUMN qr_token_hash     text        NULL,
        ADD COLUMN qr_issued_at      timestamptz NULL
    `);
    // No `IS NULL OR`: a CHECK passes on a NULL operand, so this already admits
    // "nobody has said" — and the plain form is the one `check-catalogues.test.ts`
    // watches (P85d).
    await queryRunner.query(
      `ALTER TABLE rsvps
         ADD CONSTRAINT rsvps_attendance_check
           CHECK (attendance IN (${list(ATTENDANCE_STATUSES)}))`,
    );
    await queryRunner.query(
      `ALTER TABLE rsvps
         ADD CONSTRAINT rsvps_attendance_method_check
           CHECK (attendance_method IN (${list(CHECK_IN_METHODS)}))`,
    );
    // Property 5.
    await queryRunner.query(
      `ALTER TABLE rsvps
         ADD CONSTRAINT rsvps_attendance_recorded_check
           CHECK ((attendance IS NULL) = (attendance_at IS NULL)
                  AND (attendance IS NULL) = (attendance_method IS NULL))`,
    );
    // Property 6.
    await queryRunner.query(
      `CREATE UNIQUE INDEX rsvps_qr_token_hash_unique
         ON rsvps (qr_token_hash) WHERE qr_token_hash IS NOT NULL`,
    );
    // The no-show console and the organizer's attendance list.
    await queryRunner.query(
      `CREATE INDEX rsvps_attendance_idx ON rsvps (attendance, attendance_at DESC)
       WHERE attendance IS NOT NULL`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN rsvps.attendance IS
        'RSVP-3 (P86a): what happened, as against what the person said in status. NULL is "nobody has said" — not a third status, and never rendered as a no-show.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN rsvps.qr_token_hash IS
        'sha256 of the attendee''s QR token (ADR-054). The token itself is shown once and replaced by every later ask, which is what makes a screenshot stop working.'`,
    );

    await queryRunner.query(`
      CREATE TABLE event_check_ins (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id     uuid        NOT NULL,
        rsvp_id      uuid        NOT NULL,
        user_id      uuid        NOT NULL,
        action       text        NOT NULL,
        method       text        NOT NULL,
        guests       int         NOT NULL DEFAULT 0,
        recorded_by  uuid        NULL,
        recorded_at  timestamptz NOT NULL DEFAULT now(),
        created_at   timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT event_check_ins_action_check CHECK (action IN (${list(CHECK_IN_ACTIONS)})),
        CONSTRAINT event_check_ins_method_check CHECK (method IN (${list(CHECK_IN_METHODS)})),
        CONSTRAINT event_check_ins_guests_check CHECK (guests >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX event_check_ins_event_idx ON event_check_ins (event_id, recorded_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX event_check_ins_user_idx ON event_check_ins (user_id, recorded_at DESC)`,
    );
    // The retention sweep reads by age alone.
    await queryRunner.query(
      `CREATE INDEX event_check_ins_recorded_at_idx ON event_check_ins (recorded_at)`,
    );

    await queryRunner.query(
      `COMMENT ON TABLE event_check_ins IS
        'RSVP-3 (P86a) attendance history. Append-only by the absence of a code path: RsvpStore offers an insert, reads, and exactly two deletes (the retention sweep and the erasure contributor). rsvp-append-only.test.ts greps the module for any other.'`,
    );

    /*
     * The two templates. `insertTemplateDefaults` first, because
     * `events.waitlist_expired` is new to the catalogue and has no row in a
     * database migrated before this prompt; `ON CONFLICT DO NOTHING` makes it a
     * no-op for every key that already has one.
     */
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, RSVP_WAITLIST_TEMPLATE_KEYS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_check_ins`);
    await queryRunner.query(`DROP INDEX IF EXISTS rsvps_attendance_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS rsvps_qr_token_hash_unique`);
    await queryRunner.query(
      `ALTER TABLE rsvps
         DROP CONSTRAINT IF EXISTS rsvps_attendance_recorded_check,
         DROP CONSTRAINT IF EXISTS rsvps_attendance_method_check,
         DROP CONSTRAINT IF EXISTS rsvps_attendance_check,
         DROP COLUMN IF EXISTS qr_issued_at,
         DROP COLUMN IF EXISTS qr_token_hash,
         DROP COLUMN IF EXISTS attendance_by,
         DROP COLUMN IF EXISTS attendance_method,
         DROP COLUMN IF EXISTS attendance_at,
         DROP COLUMN IF EXISTS attendance`,
    );
    await queryRunner.query(
      `ALTER TABLE event_rsvp_settings DROP COLUMN IF EXISTS waitlist_enabled`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS event_waitlist_entries`);
    // The copy stays, for the reason `CreateRsvpTables` gives: a filled template
    // is an administrator's to edit, and the release before this one simply
    // never triggers it.
  }
}
