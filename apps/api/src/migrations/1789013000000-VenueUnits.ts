/**
 * Courts and spaces — TASK-241a/b (`RST-5`; PRD §12 q1348, ADR-180 §1).
 *
 * Two new tables in the business module, nothing altered:
 *
 * - `venue_spaces`: a floor a venue's units share, cut into `cells` (one gym =
 *   4). `cell_base` is a number no other space has; a cell's key in the
 *   restaurant module's `venue_cell_holds` is `cell_base * 64 + cell`, which is
 *   what lets a conflict be refused by a plain GiST exclusion constraint with no
 *   extension (`btree_gist` would need a superuser on every environment, and
 *   migrations here never create extensions — bootstrap.sql installs them).
 * - `venue_units`: a court, table or room of one venue type, covering a set of
 *   its space's cells. Retired, never deleted, because bookings name units.
 *
 * Units for offers saved before this release are created by the service the
 * next time the venue's offers or layout are written (and by the calendar's
 * read), never here: a migration that wrote rows from another table's numbers
 * would be a second place that rule lives.
 *
 * **Backward-compatible.** Only new tables; the release before reads neither.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_UNIT_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueUnits1789013000000 implements MigrationInterface {
  name = 'VenueUnits1789013000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_spaces (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
         cell_base bigint GENERATED ALWAYS AS IDENTITY,
         name text NOT NULL,
         cells smallint NOT NULL,
         position integer NOT NULL DEFAULT 0,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_spaces_cell_base_key UNIQUE (cell_base),
         CONSTRAINT venue_spaces_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
         CONSTRAINT venue_spaces_cells_check CHECK (cells BETWEEN 1 AND 64)
       )`,
    );
    await queryRunner.query(`CREATE INDEX venue_spaces_business_idx ON venue_spaces (business_id)`);

    await queryRunner.query(
      `CREATE TABLE venue_units (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
         venue_type_id uuid NOT NULL,
         space_id uuid NOT NULL REFERENCES venue_spaces (id) ON DELETE RESTRICT,
         label text NOT NULL,
         cells smallint[] NOT NULL,
         status text NOT NULL DEFAULT 'active',
         position integer NOT NULL DEFAULT 0,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_units_status_check CHECK (status IN (${list(VENUE_UNIT_STATUSES)})),
         CONSTRAINT venue_units_label_check CHECK (char_length(label) BETWEEN 1 AND 60),
         CONSTRAINT venue_units_cells_check
           CHECK (cardinality(cells) BETWEEN 1 AND 64 AND 1 <= ALL (cells) AND 64 >= ALL (cells))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_units_business_type_idx ON venue_units (business_id, venue_type_id)`,
    );
    await queryRunner.query(`CREATE INDEX venue_units_space_idx ON venue_units (space_id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_units`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_spaces`);
  }
}
