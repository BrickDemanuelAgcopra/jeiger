/**
 * A venue type's court price and cancellation cut-off — TASK-241d (`EVT-22`;
 * PRD §12 q1348, ADR-180 §5).
 *
 * `unit_price_minor` is one unit for one hour in the venue's pricing currency;
 * set, the organizer prepays the court. `cancel_cutoff_hours` is how long
 * before the start an organizer's cancellation is still refunded (null:
 * always). Both null by default: the old behaviour.
 *
 * **Backward-compatible.** Two nullable columns.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueOfferPricing1789013040000 implements MigrationInterface {
  name = 'VenueOfferPricing1789013040000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD COLUMN unit_price_minor bigint,
         ADD COLUMN cancel_cutoff_hours smallint,
         ADD CONSTRAINT business_venue_types_unit_price_check
           CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
         ADD CONSTRAINT business_venue_types_cancel_cutoff_check
           CHECK (cancel_cutoff_hours IS NULL OR cancel_cutoff_hours BETWEEN 0 AND 720)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         DROP CONSTRAINT IF EXISTS business_venue_types_cancel_cutoff_check,
         DROP CONSTRAINT IF EXISTS business_venue_types_unit_price_check,
         DROP COLUMN IF EXISTS cancel_cutoff_hours,
         DROP COLUMN IF EXISTS unit_price_minor`,
    );
  }
}
