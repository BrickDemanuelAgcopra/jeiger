import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_BLOCK_KINDS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/**
 * TASK-284 (`EVT-25`, `BIZ-11`; PRD §12 q1498 (3)): a venue's own hours on its
 * courts — blocked, coaching, open play, a tournament.
 *
 * A block is not a booking (no event, no organizer, no payment), so it gets its
 * own tables rather than a `venue_bookings` row every reader of bookings would
 * have to learn to skip. Its cells are keyed exactly as a booking's are
 * (`cell_key` = the space's `cell_base` × 64 + the cell), and the two tables
 * keep each other out:
 *
 * - `venue_block_cells_no_overlap` refuses two blocks on one cell;
 * - a trigger on `venue_cell_holds` refuses a booking's cell over a block —
 *   the backstop for the path that lengthens holds in place (TASK-243o), every
 *   other path having read the block through `VenueBookingStore.cellHolds`
 *   under the venue lock first;
 * - a trigger on `venue_block_cells` refuses a block over a live booking cell.
 *
 * Both raise SQLSTATE 23P01 (`exclusion_violation`), which every caller
 * already maps to "taken". Nothing older reads these tables, so the release
 * before ignores them; its hold path then cannot see a block, which is why the
 * trigger stands on `venue_cell_holds` itself.
 */
export class VenueBlocks1789017950000 implements MigrationInterface {
  name = 'VenueBlocks1789017950000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_blocks (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         business_id uuid NOT NULL,
         venue_type_id uuid NOT NULL,
         unit_ids uuid[] NOT NULL,
         kind text NOT NULL,
         note text,
         slot tstzrange NOT NULL,
         created_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_blocks_kind_check CHECK (kind IN (${list(VENUE_BLOCK_KINDS)})),
         CONSTRAINT venue_blocks_slot_check
           CHECK (NOT isempty(slot) AND lower_inc(slot) AND NOT upper_inc(slot)),
         CONSTRAINT venue_blocks_note_check CHECK (note IS NULL OR char_length(note) <= 120),
         CONSTRAINT venue_blocks_units_check CHECK (cardinality(unit_ids) BETWEEN 1 AND 50)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_blocks_business_idx ON venue_blocks (business_id, upper(slot))`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_block_cells (
         block_id uuid NOT NULL REFERENCES venue_blocks (id) ON DELETE CASCADE,
         business_id uuid NOT NULL,
         space_id uuid NOT NULL,
         cell smallint NOT NULL,
         cell_key int8range NOT NULL,
         slot tstzrange NOT NULL,
         PRIMARY KEY (block_id, space_id, cell),
         CONSTRAINT venue_block_cells_cell_check CHECK (cell BETWEEN 1 AND 64),
         CONSTRAINT venue_block_cells_no_overlap EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_block_cells_business_idx ON venue_block_cells (business_id)`,
    );
    await queryRunner.query(
      `CREATE FUNCTION venue_cell_holds_not_blocked() RETURNS trigger
         LANGUAGE plpgsql AS $fn$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM venue_block_cells b
            WHERE b.cell_key && NEW.cell_key AND b.slot && NEW.slot
         ) THEN
           RAISE EXCEPTION 'the venue has blocked this cell'
             USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'venue_cell_holds_no_overlap';
         END IF;
         RETURN NEW;
       END
       $fn$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER venue_cell_holds_not_blocked
         BEFORE INSERT OR UPDATE OF slot, cell_key ON venue_cell_holds
         FOR EACH ROW EXECUTE FUNCTION venue_cell_holds_not_blocked()`,
    );
    await queryRunner.query(
      `CREATE FUNCTION venue_block_cells_not_held() RETURNS trigger
         LANGUAGE plpgsql AS $fn$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM venue_cell_holds h
            WHERE h.cell_key && NEW.cell_key AND h.slot && NEW.slot
              AND (h.expires_at IS NULL OR h.expires_at > now())
         ) THEN
           RAISE EXCEPTION 'a booking holds this cell'
             USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'venue_block_cells_no_overlap';
         END IF;
         RETURN NEW;
       END
       $fn$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER venue_block_cells_not_held
         BEFORE INSERT OR UPDATE OF slot, cell_key ON venue_block_cells
         FOR EACH ROW EXECUTE FUNCTION venue_block_cells_not_held()`,
    );
    await queryRunner.query(
      `COMMENT ON TABLE venue_blocks IS 'TASK-284 (PRD §12 q1498): a venue''s own hours on its units (blocked, coaching, open play, tournament); its cells in venue_block_cells exclude bookings both ways.'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS venue_cell_holds_not_blocked ON venue_cell_holds`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS venue_cell_holds_not_blocked()`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_block_cells`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS venue_block_cells_not_held()`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_blocks`);
  }
}
