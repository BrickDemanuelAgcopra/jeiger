/**
 * A circuit stop played in a venue-league week — TASK-248b (`TRN-3`, `RST-6`;
 * PDD §8.14, PRD §12 q1424, q1426).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_circuit_stops.league_week` | new, nullable: the week of the circuit's venue league the stop is played in |
 * | `tournament_circuit_stops_league_week_check` | new: a week is 1 or more (`smallint` bounds the rest) |
 *
 * The week is a number, not a link to `venue_league_weeks`: that table is the
 * restaurant module's, read only through `VENUE_LEAGUE_FACTS.weekOf`, which
 * answers the courts and the window the week's accepted booking holds. The
 * tournament scheduler takes those as the stop's courts and times; nothing in
 * the restaurant module is written, and no second booking is made.
 *
 * **Backward-compatible with the release before.** One nullable column it never
 * reads or writes; its inserts leave it NULL. After a `helm rollback` the old
 * release schedules a stop's matches without the week's courts — the week is
 * named only while `tournaments_circuits` is on. `down` drops the column.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

export class TournamentCircuitLeagueWeeks1789015500000 implements MigrationInterface {
  name = 'TournamentCircuitLeagueWeeks1789015500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_circuit_stops
        ADD COLUMN league_week smallint,
        ADD CONSTRAINT tournament_circuit_stops_league_week_check
          CHECK (league_week IS NULL OR league_week >= 1)
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN tournament_circuit_stops.league_week IS
        'TASK-248b (q1426): the week of the circuit''s venue league this stop is played in; its courts and window are read through VENUE_LEAGUE_FACTS.weekOf, never stored here.'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_circuit_stops
        DROP CONSTRAINT IF EXISTS tournament_circuit_stops_league_week_check,
        DROP COLUMN IF EXISTS league_week
    `);
  }
}
