/**
 * A tournament's hold on a bowling centre's lanes, and who asked — TASK-247c
 * (`TRN-6`, `RST-7`; PRD §12 q1416, q1417). The restaurant module's table only.
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `venue_tournament_holds_start_kind_check` | re-created from `TOURNAMENT_VENUE_HOLD_STARTS` (adds `lanes`) |
 * | `venue_tournament_holds.first_lane`, `.last_lane` | new, nullable: the lanes a bowling round asks for, by the centre's numbers |
 * | `venue_tournament_holds_lanes_check` | new: both lanes or neither, set exactly for a `lanes` hold, `1 ≤ first ≤ last` |
 * | `venue_tournament_holds.requested_by` | new, nullable, no foreign key: who asked (told of the answer; erased to NULL) |
 *
 * **Backward-compatible with the release before.** A widened CHECK and nullable
 * columns it never reads; every row it writes is a tee-sheet hold with both
 * lanes NULL, which the new CHECK allows. A `lanes` row this release wrote,
 * read by the release before after a `helm rollback`, reads as a tee-times
 * hold over the same window (its mapper reads anything but `shotgun` as tee
 * times) — `tournament_venue_holds` ships off, so none exists until it is on.
 *
 * `down` refuses while a lanes hold exists.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_VENUE_HOLD_STARTS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const R5_STARTS = TOURNAMENT_VENUE_HOLD_STARTS.filter((start) => start !== 'lanes');

export class VenueTournamentLanes1789015210000 implements MigrationInterface {
  name = 'VenueTournamentLanes1789015210000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE venue_tournament_holds
        DROP CONSTRAINT venue_tournament_holds_start_kind_check,
        ADD CONSTRAINT venue_tournament_holds_start_kind_check
          CHECK (start_kind IN (${list(TOURNAMENT_VENUE_HOLD_STARTS)})),
        ADD COLUMN first_lane smallint,
        ADD COLUMN last_lane smallint,
        ADD COLUMN requested_by uuid,
        ADD CONSTRAINT venue_tournament_holds_lanes_check
          CHECK (
            (first_lane IS NULL) = (last_lane IS NULL)
            AND (first_lane IS NULL) = (start_kind <> 'lanes')
            AND (first_lane IS NULL OR (first_lane >= 1 AND last_lane >= first_lane))
          )
    `);
    await queryRunner.query(
      `CREATE INDEX venue_tournament_holds_requested_by_idx
         ON venue_tournament_holds (requested_by) WHERE requested_by IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT count(*) AS n FROM venue_tournament_holds WHERE start_kind = 'lanes'`,
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Tournament lane holds exist; reverting would orphan them.');
    }
    await queryRunner.query(`DROP INDEX IF EXISTS venue_tournament_holds_requested_by_idx`);
    await queryRunner.query(`
      ALTER TABLE venue_tournament_holds
        DROP CONSTRAINT IF EXISTS venue_tournament_holds_lanes_check,
        DROP COLUMN IF EXISTS requested_by,
        DROP COLUMN IF EXISTS last_lane,
        DROP COLUMN IF EXISTS first_lane,
        DROP CONSTRAINT venue_tournament_holds_start_kind_check,
        ADD CONSTRAINT venue_tournament_holds_start_kind_check
          CHECK (start_kind IN (${list(R5_STARTS)}))
    `);
  }
}
