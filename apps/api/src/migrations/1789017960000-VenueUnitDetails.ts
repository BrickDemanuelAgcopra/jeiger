import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_UNIT_TIERS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/**
 * TASK-285 (`BIZ-11`; PRD §12 q1498 (6)): what one court says about itself —
 * its sports, indoor or not, VIP or regular, its surface. A table of its own
 * keyed by the unit rather than a column on `venue_units`, which two
 * integration suites build from hand-listed migrations; a unit with no row
 * has said nothing.
 */
export class VenueUnitDetails1789017960000 implements MigrationInterface {
  name = 'VenueUnitDetails1789017960000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_unit_details (
         unit_id uuid PRIMARY KEY,
         business_id uuid NOT NULL,
         sports text[] NOT NULL DEFAULT '{}',
         indoor boolean,
         tier text NOT NULL DEFAULT 'regular',
         surface text,
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_unit_details_tier_check CHECK (tier IN (${list(VENUE_UNIT_TIERS)})),
         CONSTRAINT venue_unit_details_sports_check CHECK (cardinality(sports) <= 10),
         CONSTRAINT venue_unit_details_surface_check
           CHECK (surface IS NULL OR char_length(surface) <= 40)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_unit_details_business_idx ON venue_unit_details (business_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_unit_details`);
  }
}
