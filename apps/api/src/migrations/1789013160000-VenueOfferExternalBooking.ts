/**
 * External booking on a venue's offer — TASK-243g (`BIZ-10`, `RST-7`; PRD §12 q1350, ADR-181 §5).
 *
 * - `external_booking_url`: the venue's own booking page for this type. Set,
 *   JEIGER takes no hold, sends no request and charges nothing. Null: booked
 *   through JEIGER as before. The CHECK is a floor (https, bounded); the full
 *   vetting is `vetVenueBookingUrl`, asked by the write.
 * - `integration_unavailable`: the venue's booking system is down, which
 *   withdraws instant booking until it is cleared.
 *
 * **Backward-compatible.** Two columns whose defaults are the old behaviour
 * (null, false); the release before selects named columns and never reads
 * them, so a `helm rollback` serves on (its offer write re-inserts the rows with
 * the defaults, which only drops the link).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_BOOKING_URL_MAX } from '@jeiger/contracts';

export class VenueOfferExternalBooking1789013160000 implements MigrationInterface {
  name = 'VenueOfferExternalBooking1789013160000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD COLUMN external_booking_url text,
         ADD COLUMN integration_unavailable boolean NOT NULL DEFAULT false,
         ADD CONSTRAINT business_venue_types_external_booking_url_check
           CHECK (external_booking_url IS NULL
                  OR (external_booking_url LIKE 'https://%'
                      AND char_length(external_booking_url) <= ${VENUE_BOOKING_URL_MAX}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         DROP CONSTRAINT IF EXISTS business_venue_types_external_booking_url_check,
         DROP COLUMN IF EXISTS integration_unavailable,
         DROP COLUMN IF EXISTS external_booking_url`,
    );
  }
}
