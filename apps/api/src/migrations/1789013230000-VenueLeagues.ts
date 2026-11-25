/**
 * League billing — TASK-243m (`RST-6`, `RST-7`; PRD §12 q1351, ADR-181 §5).
 *
 * `venue_leagues`: one weekly, counted event series turned into a league at one
 * venue, with the terms fixed when it started — the number of weeks, how long
 * before each week it is charged, and the retry offsets — so a later config
 * change cannot move money already scheduled. At most one league that is not
 * cancelled per series.
 *
 * `venue_league_weeks`: one row per week (`UNIQUE (league_id, week_no)`), the
 * week's event and, once booked, its booking. The charge's schedule lives here
 * — the first instant, the attempts made, the next one due (`NULL` once spent:
 * the week is unpaid) and the attempt in flight — while what is owed and what
 * was paid stay on the booking's `venue_booking_payments` row. A booking that is
 * a league week is skipped by the facility payment's "withdraw unpaid" pass:
 * a failed charge leaves the week unpaid, it never cancels it.
 *
 * Keyed by the series and the booking alone (no foreign key to `events`), so the
 * suites that hand-list the booking migrations can apply it.
 *
 * **Backward-compatible.** New tables; the release before reads nothing here. A
 * league started before a rollback books and charges nothing after it, and the
 * weeks it already booked stand as ordinary instant bookings whose payments
 * the older release withdraws if unpaid at their due instant.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_LEAGUE_BOOKING_REFUSALS, VENUE_LEAGUE_STATUSES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueLeagues1789013230000 implements MigrationInterface {
  name = 'VenueLeagues1789013230000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE venue_leagues (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         series_id uuid NOT NULL,
         business_id uuid NOT NULL,
         organizer_user_id uuid,
         venue_type_id uuid NOT NULL,
         weeks int NOT NULL,
         status text NOT NULL DEFAULT 'active',
         charge_lead_hours int NOT NULL,
         retry_hours int[] NOT NULL DEFAULT '{}',
         created_at timestamptz NOT NULL DEFAULT now(),
         cancelled_at timestamptz,
         cancelled_by uuid,
         CONSTRAINT venue_leagues_status_check CHECK (status IN (${list(VENUE_LEAGUE_STATUSES)})),
         CONSTRAINT venue_leagues_weeks_check CHECK (weeks >= 2),
         CONSTRAINT venue_leagues_lead_check CHECK (charge_lead_hours > 0),
         CONSTRAINT venue_leagues_cancelled_check
           CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_leagues_series_key
         ON venue_leagues (series_id) WHERE status <> 'cancelled'`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_leagues_active_idx ON venue_leagues (created_at) WHERE status = 'active'`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_leagues_organizer_idx ON venue_leagues (organizer_user_id)`,
    );
    await queryRunner.query(
      `CREATE TABLE venue_league_weeks (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         league_id uuid NOT NULL REFERENCES venue_leagues (id) ON DELETE CASCADE,
         week_no int NOT NULL,
         event_id uuid NOT NULL,
         starts_at timestamptz NOT NULL,
         booking_id uuid REFERENCES venue_bookings (id) ON DELETE SET NULL,
         booking_refusal text,
         charge_at timestamptz NOT NULL,
         attempts int NOT NULL DEFAULT 0,
         next_attempt_at timestamptz,
         attempt_transaction_id uuid,
         last_failure text,
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT venue_league_weeks_week_check CHECK (week_no >= 1),
         CONSTRAINT venue_league_weeks_attempts_check CHECK (attempts >= 0),
         CONSTRAINT venue_league_weeks_refusal_check
           CHECK (booking_refusal IN (${list(VENUE_LEAGUE_BOOKING_REFUSALS)})),
         CONSTRAINT venue_league_weeks_week_key UNIQUE (league_id, week_no),
         CONSTRAINT venue_league_weeks_event_key UNIQUE (league_id, event_id)
       )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX venue_league_weeks_booking_key
         ON venue_league_weeks (booking_id) WHERE booking_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX venue_league_weeks_due_idx
         ON venue_league_weeks (next_attempt_at) WHERE next_attempt_at IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS venue_league_weeks`);
    await queryRunner.query(`DROP TABLE IF EXISTS venue_leagues`);
  }
}
