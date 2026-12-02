/**
 * Event occasions — TASK-251 (`HOME-3`, `EVT-23`; PRD §12 q1479).
 *
 * `event_occasions`: one row per event started from Host a Party or Get a
 * Friendly Game Going — which occasion it is and the organizer's answers
 * (`PartyDetailsSchema` / `GameDetailsSchema`, validated by the API before
 * every write). Beside the event rather than columns on `events`, the
 * `event_venue_setups` arrangement, so no reader of `events` changes.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here
 * and shows such an event as the Meetup it is.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class EventOccasions1789016500000 implements MigrationInterface {
  name = 'EventOccasions1789016500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE event_occasions (
         event_id uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
         occasion text NOT NULL,
         details jsonb NOT NULL DEFAULT '{}'::jsonb,
         updated_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT event_occasions_occasion_check CHECK (occasion IN ('party', 'game')),
         CONSTRAINT event_occasions_details_check CHECK (jsonb_typeof(details) = 'object')
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_occasions`);
  }
}
