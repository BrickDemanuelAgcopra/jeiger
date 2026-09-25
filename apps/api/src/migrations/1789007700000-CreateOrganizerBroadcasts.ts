/**
 * Organizer broadcasts — P88a · TASK-088a (`NOT-1`, `SOC-4`; feature map §32
 * "Organizer broadcasts"; ADR-112).
 *
 * | table | what one row is |
 * |---|---|
 * | `organizer_broadcasts` | one message, from one sender, about one group or event, to one audience |
 * | `organizer_broadcast_recipients` | one person a broadcast was sent to |
 *
 * ## What the database holds
 *
 * 1. **The audience is frozen at send.** `audience_kind` plus, for a custom
 *    segment, the people named (`custom_user_ids`), and `targeted_count` —
 *    the audience's size at that instant. Who actually receives it is decided
 *    page by page as the fan-out runs, against the subject's people *then*, so
 *    somebody who left the group in between is not messaged; the recipients
 *    table is what was sent.
 * 2. **A custom segment names people and only a custom segment does**:
 *    `(audience_kind = 'custom') = (custom_user_ids IS NOT NULL)`.
 * 3. **The subject's and the sender's names are frozen too** (`subject_name`,
 *    `sender_name`). A recipient opening the message next month reads what was
 *    sent, not what the group is called now — P67's rule for a match's terms.
 * 4. **The throttle counts rows.** `broadcast.subject_limit` and
 *    `broadcast.sender_limit` are sliding windows over `created_at`, counted
 *    under advisory locks, so the two indexes below are the throttle's.
 * 5. **One row per person per broadcast** — the recipients' primary key — which
 *    is what makes a redelivered fan-out page harmless.
 *
 * ## No foreign keys outward
 *
 * `subject_id`, `sender_user_id` and `user_id` name rows other modules own
 * (`groups`, `events`, `users`), which this module may not read. What removes an
 * erased account's rows is this module's data-rights contributor. The one
 * foreign key is inward: a recipient row cascades with its broadcast.
 */

import {
  BROADCAST_AUDIENCE_KINDS,
  BROADCAST_STATUSES,
  BROADCAST_SUBJECT_TYPES,
} from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateOrganizerBroadcasts1789007700000 implements MigrationInterface {
  name = 'CreateOrganizerBroadcasts1789007700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE organizer_broadcasts (
        id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_type    text        NOT NULL,
        subject_id      uuid        NOT NULL,
        subject_name    text        NOT NULL,
        sender_user_id  uuid        NOT NULL,
        sender_name     text        NOT NULL,
        audience_kind   text        NOT NULL,
        custom_user_ids uuid[],
        title           text        NOT NULL,
        body            text        NOT NULL,
        status          text        NOT NULL DEFAULT 'queued',
        targeted_count  integer     NOT NULL,
        page_count      integer     NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        completed_at    timestamptz,
        CONSTRAINT organizer_broadcasts_subject_type_check
          CHECK (subject_type IN (${list(BROADCAST_SUBJECT_TYPES)})),
        CONSTRAINT organizer_broadcasts_audience_kind_check
          CHECK (audience_kind IN (${list(BROADCAST_AUDIENCE_KINDS)})),
        CONSTRAINT organizer_broadcasts_status_check
          CHECK (status IN (${list(BROADCAST_STATUSES)})),
        CONSTRAINT organizer_broadcasts_custom_check
          CHECK ((audience_kind = 'custom') = (custom_user_ids IS NOT NULL)),
        CONSTRAINT organizer_broadcasts_copy_check
          CHECK (length(title) > 0 AND length(body) > 0),
        CONSTRAINT organizer_broadcasts_counts_check
          CHECK (targeted_count >= 0 AND page_count >= 0),
        -- A broadcast is finished exactly when it has a completion instant. The
        -- statuses are written literally, and pinned by a test beside the
        -- catalogue, because check-catalogues.test.ts watches the plain
        -- IN-list form only (P86a).
        CONSTRAINT organizer_broadcasts_completed_check
          CHECK ((status IN ('sent', 'failed')) = (completed_at IS NOT NULL))
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE organizer_broadcasts IS ` +
        `'NOT-1 / feature map 32. One organizer message to one audience of one group or event. ` +
        `The audience is frozen at send; the recipients table is who it reached.'`,
    );
    // The subject's campaign list, and the per-subject throttle window.
    await queryRunner.query(
      `CREATE INDEX organizer_broadcasts_subject_idx ` +
        `ON organizer_broadcasts (subject_type, subject_id, created_at DESC)`,
    );
    // The per-sender throttle window, and erasure.
    await queryRunner.query(
      `CREATE INDEX organizer_broadcasts_sender_idx ` +
        `ON organizer_broadcasts (sender_user_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE organizer_broadcast_recipients (
        broadcast_id uuid        NOT NULL REFERENCES organizer_broadcasts (id) ON DELETE CASCADE,
        user_id      uuid        NOT NULL,
        page_no      integer     NOT NULL,
        opened_at    timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT organizer_broadcast_recipients_pkey PRIMARY KEY (broadcast_id, user_id),
        CONSTRAINT organizer_broadcast_recipients_page_check CHECK (page_no >= 0)
      )
    `);
    await queryRunner.query(
      `COMMENT ON TABLE organizer_broadcast_recipients IS ` +
        `'One person a broadcast was sent to. opened_at is the first time they opened it.'`,
    );
    // A recipient's own read, and erasure.
    await queryRunner.query(
      `CREATE INDEX organizer_broadcast_recipients_user_idx ` +
        `ON organizer_broadcast_recipients (user_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS organizer_broadcast_recipients`);
    await queryRunner.query(`DROP TABLE IF EXISTS organizer_broadcasts`);
  }
}
