/**
 * A venue booking whose subject is a tournament — TASK-247b (`TRN-6`, `RST-7`;
 * PRD §12 q1412, q1413). The restaurant half of TASK-247b's schema
 * (`1789015100000-TournamentMatchPlayVenueHolds` is the tournament half).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `venue_bookings.event_id` | `NOT NULL` dropped |
 * | `venue_bookings.tournament_id` | new, nullable, **no foreign key** (another module's table, q1401's rule) |
 * | `venue_bookings_subject_check` | new: exactly one of `event_id`, `tournament_id` |
 * | `venue_tournament_holds` | new: what a tournament booking asks of the tee sheet — the golf offer, an opaque key the tournament names the round by, a label for the venue, tee times or shotgun |
 *
 * **Backward-compatible with the release before.** That release writes
 * `event_id` on every booking it makes, so the dropped `NOT NULL` and the new
 * CHECK refuse nothing it does; it never reads the new column or table. A
 * tournament booking this release wrote, read by the release before after a
 * `helm rollback`, has a NULL `event_id`: that release's event lookups find no
 * event for it, and its venue lists render it as a booking with no event (q1413).
 *
 * `down` refuses while a tournament booking exists.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_VENUE_HOLD_STARTS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueTournamentBookings1789015110000 implements MigrationInterface {
  name = 'VenueTournamentBookings1789015110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE venue_bookings
        ALTER COLUMN event_id DROP NOT NULL,
        ADD COLUMN tournament_id uuid,
        ADD CONSTRAINT venue_bookings_subject_check
          CHECK (num_nonnulls(event_id, tournament_id) = 1)
    `);
    await queryRunner.query(
      `CREATE INDEX venue_bookings_tournament_idx
         ON venue_bookings (tournament_id) WHERE tournament_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_tournament_holds (
         booking_id uuid PRIMARY KEY REFERENCES venue_bookings (id) ON DELETE CASCADE,
         tournament_id uuid NOT NULL,
         hold_key text NOT NULL,
         label text NOT NULL,
         venue_type_id uuid NOT NULL,
         start_kind text NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_tournament_holds_start_kind_check
           CHECK (start_kind IN (${list(TOURNAMENT_VENUE_HOLD_STARTS)})),
         CONSTRAINT venue_tournament_holds_key_length_check
           CHECK (char_length(hold_key) BETWEEN 1 AND 120),
         CONSTRAINT venue_tournament_holds_label_length_check
           CHECK (char_length(label) BETWEEN 1 AND 240)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_tournament_holds_key_idx
         ON venue_tournament_holds (tournament_id, hold_key)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT count(*) AS n FROM venue_bookings WHERE tournament_id IS NOT NULL`,
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Tournament venue bookings exist; reverting would orphan them.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS venue_tournament_holds`);
    await queryRunner.query(`DROP INDEX IF EXISTS venue_bookings_tournament_idx`);
    await queryRunner.query(`
      ALTER TABLE venue_bookings
        DROP CONSTRAINT IF EXISTS venue_bookings_subject_check,
        DROP COLUMN IF EXISTS tournament_id,
        ALTER COLUMN event_id SET NOT NULL
    `);
  }
}
