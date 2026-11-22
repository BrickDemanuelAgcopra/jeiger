/**
 * Instant booking on a venue's offer — TASK-241c (`EVT-22`; PRD §12 q1348,
 * ADR-180 §4).
 *
 * `business_venue_types.instant_book` lets organizers book that type's free
 * units at once; `min_notice_hours` is how far ahead (Peerspace's rule: inside
 * it the booking is a request). Both default to the old behaviour: off, 24.
 *
 * **Backward-compatible.** Two columns with defaults; the release before
 * neither reads nor writes them.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueOfferInstantBook1789013020000 implements MigrationInterface {
  name = 'VenueOfferInstantBook1789013020000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD COLUMN instant_book boolean NOT NULL DEFAULT false,
         ADD COLUMN min_notice_hours smallint NOT NULL DEFAULT 24,
         ADD CONSTRAINT business_venue_types_min_notice_check
           CHECK (min_notice_hours BETWEEN 0 AND 720)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         DROP CONSTRAINT IF EXISTS business_venue_types_min_notice_check,
         DROP COLUMN IF EXISTS min_notice_hours,
         DROP COLUMN IF EXISTS instant_book`,
    );
  }
}
