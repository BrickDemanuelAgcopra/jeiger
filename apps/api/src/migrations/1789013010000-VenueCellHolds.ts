/**
 * Which units a venue booking holds, and the cells it takes — TASK-241a/b
 * (`RST-5`; PRD §12 q1348, ADR-180 §2).
 *
 * Two new tables in the restaurant module (the owner of `venue_bookings`):
 *
 * - `venue_booking_units`: the courts a booking was given.
 * - `venue_cell_holds`: one row per cell of each held unit, for the booking's
 *   slot. `EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)` refuses a second
 *   row for the same cell over an overlapping half-open slot, with SQLSTATE
 *   23P01. `cell_key` is the point range `[cell_base * 64 + cell, … + 1)` of
 *   the business module's space, so `&&` on it is equality — the range GiST
 *   operator class is built in, and no extension is needed.
 *
 * A row lives while its booking holds the cells: the service deletes them in
 * the transaction that declines, cancels or expires the booking. `expires_at`
 * is a hold's deadline (TASK-241c); the constraint cannot see `now()`, so a
 * lapsed hold's rows are deleted under the venue's lock before any insert.
 *
 * No foreign key leaves the module except to `venue_bookings` (cascade).
 *
 * **Backward-compatible.** Only new tables.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VenueCellHolds1789013010000 implements MigrationInterface {
  name = 'VenueCellHolds1789013010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_booking_units (
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         unit_id uuid NOT NULL,
         PRIMARY KEY (booking_id, unit_id)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_booking_units_unit_idx ON venue_booking_units (unit_id)`,
    );

    await queryRunner.query(
      `CREATE TABLE venue_cell_holds (
         booking_id uuid NOT NULL REFERENCES venue_bookings (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         space_id uuid NOT NULL,
         cell smallint NOT NULL,
         cell_key int8range NOT NULL,
         slot tstzrange NOT NULL,
         expires_at timestamptz,
         PRIMARY KEY (booking_id, space_id, cell),
         CONSTRAINT venue_cell_holds_cell_check CHECK (cell BETWEEN 1 AND 64),
         CONSTRAINT venue_cell_holds_slot_check
           CHECK (NOT isempty(slot) AND lower_inc(slot) AND NOT upper_inc(slot)),
         CONSTRAINT venue_cell_holds_no_overlap EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_cell_holds_business_idx ON venue_cell_holds (business_id, expires_at)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_cell_holds`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_booking_units`);
  }
}
