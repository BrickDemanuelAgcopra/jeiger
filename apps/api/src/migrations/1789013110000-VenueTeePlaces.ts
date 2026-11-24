/**
 * Tee-time places — TASK-243c (`RST-7`; PRD §12 q1350, ADR-181 §3).
 *
 * A golf booking holds `places` at one `tee_time` (whole, when `exclusive`) for
 * the round `holes`. An exclusion constraint cannot say "at most four players",
 * so capacity is summed under the venue advisory lock (ADR-052); the row lives
 * and dies with its booking as `venue_cell_holds` do: `expires_at` mirrors a
 * hold's deadline, cleared when the hold is confirmed, and the row is deleted
 * when the booking lets go.
 *
 * Its own migration, keyed by the booking alone, so the suites that hand-list
 * the venue booking migrations can take it without the venue-type tables.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 * Rows written before a rollback are ignored by it, which only errs toward the
 * course being asked by request again.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_TEE_PLAYERS_MAX } from '@jeiger/contracts';

export class VenueTeePlaces1789013110000 implements MigrationInterface {
  name = 'VenueTeePlaces1789013110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_tee_places (
         booking_id uuid PRIMARY KEY REFERENCES venue_bookings (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         tee_time timestamptz NOT NULL,
         places smallint NOT NULL,
         exclusive boolean NOT NULL DEFAULT false,
         holes smallint NOT NULL,
         expires_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_tee_places_places_check CHECK (places BETWEEN 1 AND ${VENUE_TEE_PLAYERS_MAX}),
         CONSTRAINT venue_tee_places_holes_check CHECK (holes IN (9, 18))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_tee_places_tee_idx ON venue_tee_places (business_id, venue_type_id, tee_time)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_tee_places`);
  }
}
