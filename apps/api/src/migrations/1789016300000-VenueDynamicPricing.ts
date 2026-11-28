/**
 * Dynamic venue pricing — TASK-243p (`RST-6`, `RST-7`, `MON-3`; PRD §12 q1465–q1469).
 *
 * `venue_offer_pricing`: one row per offer (`business_id`, `venue_type_id`) that
 * prices by more than its single `unit_price_minor` — its day-and-time rates
 * (`rates`, a JSON array the contracts schema `VenueRateSchema` reads) and,
 * when it opted in, its demand tiers (`demand_tiers`; `NULL` = no demand
 * pricing). Its own table rather than columns on `business_venue_types`, whose
 * rows the offers write replaces whole: editing an offer's units or details
 * leaves its pricing alone. Keyed by the business alone (no foreign key), so the
 * suites that hand-list the business migrations need not apply it.
 *
 * `venue_booking_prices`: the price copied onto a booking when it is held (or a
 * request accepted) — the amount for its units over its slot, the segments and
 * the demand multiplier that made it, and the occupancy read then. The facility
 * payment reads it and never prices the booking again.
 *
 * **Backward-compatible.** New tables; the release before reads nothing here,
 * prices a booking at `unit_price_minor` as it always did, and a payment that
 * release opens for a booking held under this one is priced the old way.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueDynamicPricing1789016300000 implements MigrationInterface {
  name = 'VenueDynamicPricing1789016300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_offer_pricing (
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         rates jsonb NOT NULL DEFAULT '[]'::jsonb,
         demand_tiers jsonb,
         updated_by uuid,
         updated_at timestamptz NOT NULL DEFAULT now(),
         PRIMARY KEY (business_id, venue_type_id),
         CONSTRAINT venue_offer_pricing_rates_check CHECK (jsonb_typeof(rates) = 'array'),
         CONSTRAINT venue_offer_pricing_demand_check
           CHECK (demand_tiers IS NULL OR jsonb_typeof(demand_tiers) = 'array')
       )`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_booking_prices (
         booking_id uuid PRIMARY KEY REFERENCES venue_bookings (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         units int NOT NULL,
         duration_min int NOT NULL,
         base_price_minor bigint NOT NULL,
         amount_minor bigint NOT NULL,
         multiplier_bp int NOT NULL,
         occupancy_bp int,
         demand boolean NOT NULL,
         segments jsonb NOT NULL,
         currency char(3) NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_booking_prices_units_check CHECK (units >= 1 AND duration_min >= 1),
         CONSTRAINT venue_booking_prices_amount_check
           CHECK (amount_minor >= 0 AND base_price_minor >= 0 AND multiplier_bp >= 1),
         CONSTRAINT venue_booking_prices_occupancy_check
           CHECK (occupancy_bp IS NULL OR occupancy_bp BETWEEN 0 AND 10000),
         CONSTRAINT venue_booking_prices_segments_check CHECK (jsonb_typeof(segments) = 'array')
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_prices_business_idx ON venue_booking_prices (business_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_prices`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_offer_pricing`);
  }
}
