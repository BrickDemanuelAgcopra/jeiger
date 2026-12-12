import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_PROMO_KINDS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/**
 * TASK-287 (`BIZ-11`; PRD §12 q1498 (9)): a venue's promo codes and the
 * discount each booking took. A use is a `venue_booking_promos` row whose
 * booking still stands, so a lapsed hold gives its use back with nothing to
 * undo; the discount is copied when the courts are held, under the venue lock.
 */
export class VenuePromoCodes1789017980000 implements MigrationInterface {
  name = 'VenuePromoCodes1789017980000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_promo_codes (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL,
         code text NOT NULL,
         kind text NOT NULL,
         percent_bp integer,
         amount_minor bigint,
         venue_type_id uuid,
         starts_at timestamptz,
         ends_at timestamptz,
         max_uses integer,
         active boolean NOT NULL DEFAULT true,
         created_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_promo_codes_kind_check CHECK (kind IN (${list(VENUE_PROMO_KINDS)})),
         CONSTRAINT venue_promo_codes_code_check CHECK (code = upper(code) AND char_length(code) BETWEEN 3 AND 24),
         CONSTRAINT venue_promo_codes_percent_check
           CHECK ((kind = 'percent') = (percent_bp IS NOT NULL) AND (percent_bp IS NULL OR percent_bp BETWEEN 1 AND 10000)),
         CONSTRAINT venue_promo_codes_amount_check
           CHECK ((kind = 'amount') = (amount_minor IS NOT NULL) AND (amount_minor IS NULL OR amount_minor >= 1)),
         CONSTRAINT venue_promo_codes_window_check
           CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
         CONSTRAINT venue_promo_codes_uses_check CHECK (max_uses IS NULL OR max_uses >= 1)
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_promo_codes_code_key ON venue_promo_codes (business_id, code)`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_booking_promos (
         booking_id uuid PRIMARY KEY REFERENCES venue_bookings (id) ON DELETE CASCADE,
         promo_id uuid NOT NULL REFERENCES venue_promo_codes (id) ON DELETE RESTRICT,
         code text NOT NULL,
         kind text NOT NULL,
         percent_bp integer,
         amount_minor bigint,
         -- What it took off the courts, set when the booking's payment opens.
         discount_minor bigint CHECK (discount_minor IS NULL OR discount_minor >= 0),
         applied_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_booking_promos_kind_check CHECK (kind IN (${list(VENUE_PROMO_KINDS)}))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_promos_promo_idx ON venue_booking_promos (promo_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_promos`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_promo_codes`);
  }
}
