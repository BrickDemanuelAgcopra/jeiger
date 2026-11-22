/**
 * Location-only places — TASK-241f (`BIZ-10`; PRD §12 q1348, ADR-180 §6).
 *
 * `business_venue_modes` says a listing is a place an event is held at rather
 * than a venue that takes bookings. Its own table rather than a `businesses`
 * column: ten integration suites hand-list the business migrations, and a row
 * here is absent for every listing that is simply bookable.
 *
 * **Backward-compatible.** A new table; the release before reads nothing here.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { VENUE_MODES } from '@jeiger/contracts';

const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class VenueModes1789013060000 implements MigrationInterface {
  name = 'VenueModes1789013060000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE business_venue_modes (
         business_id uuid PRIMARY KEY REFERENCES businesses (id) ON DELETE CASCADE,
         mode text NOT NULL,
         updated_by uuid,
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT business_venue_modes_mode_check CHECK (mode IN (${list(VENUE_MODES)}))
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS business_venue_modes`);
  }
}
