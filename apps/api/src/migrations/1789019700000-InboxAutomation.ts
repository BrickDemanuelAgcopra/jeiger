/**
 * Inbox automation for a business (TASK-332 · `INB-2`, PRD §12 q1520).
 *
 * - **`inbox_automation`** — one row per business: its instant reply, away
 *   message and follow-up sequence, as the contracts shape (`settings`).
 * - **`inbox_saved_replies`** — text a team member inserts into the composer.
 * - **`inbox_thread_activity`** — what the automation needs to know about a
 *   thread and nothing more: when each side last wrote, whether the customer
 *   opted out, and which automatic lines have already been written. It is what
 *   makes "once per thread" and "stop on a reply" facts rather than hopes.
 * - **`inbox_follow_ups`** — a scheduled line: the words frozen when it was
 *   scheduled, when it falls due, and how it ended. `UNIQUE (conversation_id,
 *   anchor_at, step)` is what makes a redelivered event schedule once. Its
 *   deadline is a column; one sweep reads the rows that are due.
 *
 * No foreign key to `conversations` or `businesses`: threads are erased with
 * their people (`AUTH-6`), and these rows hold no message of theirs.
 */

import { INBOX_FOLLOW_UP_STATUSES, INBOX_FOLLOW_UP_STOPS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export class InboxAutomation1789019700000 implements MigrationInterface {
  name = 'InboxAutomation1789019700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE inbox_automation (
        business_id uuid PRIMARY KEY,
        settings    jsonb NOT NULL,
        updated_by  uuid,
        updated_at  timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE inbox_saved_replies (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_id uuid NOT NULL,
        title       text NOT NULL,
        body        text NOT NULL,
        created_by  uuid,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT inbox_saved_replies_title_check CHECK (char_length(title) BETWEEN 1 AND 80),
        CONSTRAINT inbox_saved_replies_body_check CHECK (char_length(body) BETWEEN 1 AND 2000)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX inbox_saved_replies_business_idx ON inbox_saved_replies (business_id, title)`,
    );
    await queryRunner.query(`
      CREATE TABLE inbox_thread_activity (
        conversation_id  uuid PRIMARY KEY,
        business_id      uuid NOT NULL,
        customer_last_at timestamptz,
        business_last_at timestamptz,
        opted_out_at     timestamptz,
        instant_sent_at  timestamptz,
        away_sent_at     timestamptz,
        updated_at       timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE inbox_follow_ups (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id uuid NOT NULL,
        business_id     uuid NOT NULL,
        step            integer NOT NULL,
        body            text NOT NULL,
        anchor_at       timestamptz NOT NULL,
        due_at          timestamptz NOT NULL,
        status          text NOT NULL DEFAULT 'pending',
        stop_reason     text,
        settled_at      timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT inbox_follow_ups_status_check
          CHECK (status IN (${list(INBOX_FOLLOW_UP_STATUSES)})),
        CONSTRAINT inbox_follow_ups_stop_check
          CHECK (stop_reason IN (${list(INBOX_FOLLOW_UP_STOPS)})),
        CONSTRAINT inbox_follow_ups_step_check CHECK (step >= 0),
        CONSTRAINT inbox_follow_ups_due_check CHECK (due_at > anchor_at),
        -- A stopped row says why; a sent or waiting one has no reason.
        CONSTRAINT inbox_follow_ups_reason_check
          CHECK ((status = 'stopped') = (stop_reason IS NOT NULL)),
        CONSTRAINT inbox_follow_ups_once UNIQUE (conversation_id, anchor_at, step)
      )
    `);
    // The sweep's only read.
    await queryRunner.query(
      `CREATE INDEX inbox_follow_ups_due_idx ON inbox_follow_ups (due_at) WHERE status = 'pending'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Preferences and schedules: nothing else refers to them.
    await queryRunner.query(`DROP TABLE inbox_follow_ups`);
    await queryRunner.query(`DROP TABLE inbox_thread_activity`);
    await queryRunner.query(`DROP TABLE inbox_saved_replies`);
    await queryRunner.query(`DROP TABLE inbox_automation`);
  }
}
