import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_LEAGUE_BOOKING_REFUSALS } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The two refusals TASK-286/287 added to the hold (a league week records the hold's). */
const ADDED = ['rules', 'promo'];

/**
 * TASK-286/287 (PRD §12 q1498): `VENUE_LEAGUE_BOOKING_REFUSALS` is the hold's
 * refusals plus `other`, and the hold gained `rules` and `promo`. The CHECK
 * on `venue_league_weeks.booking_refusal` was built from the catalogue once,
 * so a database made before keeps the old list: drop and re-add it, widened.
 * Down narrows it back after recording any new refusal as `other`.
 */
export class WidenVenueLeagueRefusals1789017990000 implements MigrationInterface {
  name = 'WidenVenueLeagueRefusals1789017990000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE venue_league_weeks DROP CONSTRAINT IF EXISTS venue_league_weeks_refusal_check`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_league_weeks ADD CONSTRAINT venue_league_weeks_refusal_check
         CHECK (booking_refusal IN (${list(VENUE_LEAGUE_BOOKING_REFUSALS)}))`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const before = VENUE_LEAGUE_BOOKING_REFUSALS.filter((value) => !ADDED.includes(value));
    await queryRunner.query(
      `UPDATE venue_league_weeks SET booking_refusal = 'other'
        WHERE booking_refusal IN (${list(ADDED)})`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_league_weeks DROP CONSTRAINT IF EXISTS venue_league_weeks_refusal_check`,
    );
    await queryRunner.query(
      `ALTER TABLE venue_league_weeks ADD CONSTRAINT venue_league_weeks_refusal_check
         CHECK (booking_refusal IN (${list(before)}))`,
    );
  }
}
