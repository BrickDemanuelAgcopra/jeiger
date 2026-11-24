/**
 * Rain checks and lost-time credits — TASK-243f (`RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * `venue_rain_checks`: one credit per (booking it was issued for, kind), so a
 * closure run twice issues nothing twice. Worth money (`value`, with its
 * currency), places or minutes; held by the organizer of that booking.
 * `venue_rain_check_redemptions`: the history, one row per booking it was
 * redeemed against; what is left is the amount less their sum, decided under
 * the check's row lock. Keyed by the booking alone (no foreign key to any offer
 * table), so the suites that hand-list the booking migrations can apply it.
 *
 * **Backward-compatible.** New tables; the release before reads nothing here.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_RAIN_CHECK_KINDS,
  VENUE_RAIN_CHECK_REASONS,
  VENUE_RAIN_CHECK_UNITS,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueRainChecks1789013150000 implements MigrationInterface {
  name = 'VenueRainChecks1789013150000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_rain_checks (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL,
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         holder_user_id uuid NOT NULL,
         kind text NOT NULL,
         reason text NOT NULL,
         unit text NOT NULL,
         amount bigint NOT NULL,
         currency char(3),
         restrictions text,
         expires_at timestamptz NOT NULL,
         issued_by uuid,
         issued_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_rain_checks_kind_check CHECK (kind IN (${list(VENUE_RAIN_CHECK_KINDS)})),
         CONSTRAINT venue_rain_checks_reason_check CHECK (reason IN (${list(VENUE_RAIN_CHECK_REASONS)})),
         CONSTRAINT venue_rain_checks_unit_check CHECK (unit IN (${list(VENUE_RAIN_CHECK_UNITS)})),
         CONSTRAINT venue_rain_checks_amount_check CHECK (amount > 0),
         CONSTRAINT venue_rain_checks_currency_check CHECK ((unit = 'value') = (currency IS NOT NULL)),
         CONSTRAINT venue_rain_checks_once_key UNIQUE (booking_id, kind)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_rain_checks_holder_idx ON venue_rain_checks (holder_user_id, business_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_rain_checks_business_idx ON venue_rain_checks (business_id, issued_at DESC)`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_rain_check_redemptions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         rain_check_id uuid NOT NULL REFERENCES venue_rain_checks (id) ON DELETE CASCADE,
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         amount bigint NOT NULL,
         redeemed_by uuid,
         redeemed_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_rain_check_redemptions_amount_check CHECK (amount > 0)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_rain_check_redemptions_check_idx
         ON venue_rain_check_redemptions (rain_check_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_rain_check_redemptions_booking_idx
         ON venue_rain_check_redemptions (booking_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_rain_check_redemptions`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_rain_checks`);
  }
}
