/**
 * Lane rules on a venue's offer — TASK-243b (`RST-6`; PRD §12 q1350, ADR-181 §1).
 *
 * - `turnaround_minutes`: the units stay taken this long after a booking's slot
 *   (a lane being reset); the cell holds cover `[start, end + turnaround)`.
 * - `max_per_unit`: the most people one unit takes (bowlers per lane); a booking
 *   needs at least ⌈party ÷ max⌉ units. Null: no cap.
 * - `adjacency`: whether a multi-unit booking must take neighbouring units.
 *
 * **Backward-compatible.** Three columns whose defaults are the old behaviour
 * (0, null, `none`); the release before selects named columns and never reads
 * them, so a `helm rollback` serves on.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VENUE_MAX_PER_UNIT_MAX,
  VENUE_TURNAROUND_MAX,
  VENUE_UNIT_ADJACENCIES,
} from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueOfferLaneRules1789013090000 implements MigrationInterface {
  name = 'VenueOfferLaneRules1789013090000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         ADD COLUMN turnaround_minutes smallint NOT NULL DEFAULT 0,
         ADD COLUMN max_per_unit smallint,
         ADD COLUMN adjacency text NOT NULL DEFAULT 'none',
         ADD CONSTRAINT business_venue_types_turnaround_check
           CHECK (turnaround_minutes BETWEEN 0 AND ${VENUE_TURNAROUND_MAX}),
         ADD CONSTRAINT business_venue_types_max_per_unit_check
           CHECK (max_per_unit IS NULL OR max_per_unit BETWEEN 1 AND ${VENUE_MAX_PER_UNIT_MAX}),
         ADD CONSTRAINT business_venue_types_adjacency_check
           CHECK (adjacency IN (${list(VENUE_UNIT_ADJACENCIES)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE business_venue_types
         DROP CONSTRAINT IF EXISTS business_venue_types_adjacency_check,
         DROP CONSTRAINT IF EXISTS business_venue_types_max_per_unit_check,
         DROP CONSTRAINT IF EXISTS business_venue_types_turnaround_check,
         DROP COLUMN IF EXISTS adjacency,
         DROP COLUMN IF EXISTS max_per_unit,
         DROP COLUMN IF EXISTS turnaround_minutes`,
    );
  }
}
