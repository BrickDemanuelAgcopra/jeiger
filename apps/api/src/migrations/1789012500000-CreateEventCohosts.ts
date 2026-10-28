/**
 * TASK-171 · `EVT-14`: co-hosts of a Meetup Event (PRD §12 q1268, q1271;
 * PDD §8.13).
 *
 * One row per (event, person), reused when a declined or removed person is
 * invited again. The invariants, each a CHECK the database holds:
 *
 *  1. `status` is one of `EVENT_COHOST_STATUSES` (the watched `${list(X)}` form).
 *  2. Only a pending invitation is unanswered: `answered_at` is written by the
 *     accept, the decline or the removal, and cleared by a fresh invitation.
 *  3. Nobody invites themselves.
 *
 * `invited_by` is null once the inviter's account is erased (the 28-day job):
 * the co-host keeps their place, and the row stops naming who asked.
 * `user_id` and `invited_by` carry no foreign key: `users` is the identity
 * module's table, as `event_hosts.user_id` and `event_participants.user_id`
 * already name accounts. The event's rows go with it (`ON DELETE CASCADE`).
 *
 * Purely additive, so the release before this one runs against it unchanged.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { EVENT_COHOST_STATUSES } from '@jeiger/contracts';

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateEventCohosts1789012500000 implements MigrationInterface {
  name = 'CreateEventCohosts1789012500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE event_cohosts (
        event_id     uuid        NOT NULL REFERENCES events (id) ON DELETE CASCADE,
        user_id      uuid        NOT NULL,
        status       text        NOT NULL DEFAULT 'pending',
        invited_by   uuid        NULL,
        invited_at   timestamptz NOT NULL DEFAULT now(),
        answered_at  timestamptz NULL,
        PRIMARY KEY (event_id, user_id),
        CONSTRAINT event_cohosts_status_check CHECK (status IN (${list(EVENT_COHOST_STATUSES)})),
        CONSTRAINT event_cohosts_answered_check CHECK ((status = 'pending') = (answered_at IS NULL)),
        CONSTRAINT event_cohosts_self_check CHECK (user_id <> invited_by)
      )
    `);
    // "Am I a co-host of this?" and "what am I invited to?" — the live rows only.
    await queryRunner.query(
      `CREATE INDEX event_cohosts_user_live_idx ON event_cohosts (user_id)
         WHERE status IN ('pending', 'accepted')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_cohosts`);
  }
}
