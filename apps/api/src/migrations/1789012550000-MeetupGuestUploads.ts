/**
 * TASK-175 · `EVT-16`: a Meetup's hosts decide whether its guests may add
 * photos to the album (PRD §12 q1283). One boolean on the RSVP settings, on
 * by default — the switch takes a right away, it does not grant one. Purely
 * additive.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MeetupGuestUploads1789012550000 implements MigrationInterface {
  name = 'MeetupGuestUploads1789012550000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE event_rsvp_settings ADD COLUMN guest_uploads_enabled boolean NOT NULL DEFAULT true`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE event_rsvp_settings DROP COLUMN guest_uploads_enabled`);
  }
}
