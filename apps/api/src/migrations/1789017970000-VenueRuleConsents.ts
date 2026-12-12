import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * TASK-286 (`BIZ-11`; PRD §12 q1498 (8)): the court rules an organizer agreed
 * to when holding courts, copied as they read then — OpenCourt's players agree
 * before paying. Keyed by the booking, in its own table (`venue_bookings` is
 * borrowed by a dozen hand-listed suites).
 */
export class VenueRuleConsents1789017970000 implements MigrationInterface {
  name = 'VenueRuleConsents1789017970000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_rule_consents (
         booking_id uuid PRIMARY KEY REFERENCES venue_bookings (id) ON DELETE CASCADE,
         rules text[] NOT NULL,
         accepted_by uuid NOT NULL,
         accepted_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_booking_rule_consents_rules_check CHECK (cardinality(rules) BETWEEN 1 AND 20)
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_rule_consents`);
  }
}
