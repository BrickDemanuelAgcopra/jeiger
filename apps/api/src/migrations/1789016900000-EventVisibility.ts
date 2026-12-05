/**
 * Event visibility — TASK-258b (`EVT-24`, `EVT-1`; PRD §12 q1486).
 *
 * `event_visibility`: one row per event whose organizer chose `unlisted` or
 * `private` (or set `public` back). Beside the event rather than a column on
 * `events`, the `event_occasions` arrangement, so no reader of `events` and no
 * suite that hand-lists the event migrations changes shape.
 *
 * **Backward-compatible with the release before.** A new table it never reads;
 * no row reads as public, which is what every event was before.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { EVENT_VISIBILITIES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class EventVisibility1789016900000 implements MigrationInterface {
  name = 'EventVisibility1789016900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE event_visibility (
         event_id uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
         visibility text NOT NULL,
         updated_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT event_visibility_visibility_check
           CHECK (visibility IN (${list(EVENT_VISIBILITIES)}))
       )`,
    );
    // The lists ask "which of these are not public" by id.
    await queryRunner.query(
      `CREATE INDEX event_visibility_unlisted_idx ON event_visibility (event_id)
         WHERE visibility <> 'public'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_visibility`);
  }
}
