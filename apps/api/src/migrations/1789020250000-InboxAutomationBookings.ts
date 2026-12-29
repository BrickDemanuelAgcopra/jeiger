/**
 * A follow-up sequence stops when the customer books (TASK-332 · `INB-2`,
 * PRD §12 q1520).
 *
 * | object | change |
 * |---|---|
 * | `inbox_thread_activity.customer_booked_at` | new, nullable: the customer's newest booking with the business that a domain event told the inbox of |
 * | `inbox_follow_ups_stop_check` | re-created from `INBOX_FOLLOW_UP_STOPS` (adds `customer_booked`) |
 *
 * **Backward-compatible with the release before**: one nullable column that
 * release never names, and one widened CHECK whose new value it never writes.
 * `down` refuses while any row carries the value.
 */

import { INBOX_FOLLOW_UP_STOPS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const ADDED = 'customer_booked';

/** The reasons of the release before. */
const PRE_BOOKING_STOPS: readonly string[] = INBOX_FOLLOW_UP_STOPS.filter(
  (reason) => reason !== ADDED,
);

export class InboxAutomationBookings1789020250000 implements MigrationInterface {
  name = 'InboxAutomationBookings1789020250000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE inbox_thread_activity ADD COLUMN customer_booked_at timestamptz`,
    );
    await queryRunner.query(`
      ALTER TABLE inbox_follow_ups
        DROP CONSTRAINT inbox_follow_ups_stop_check,
        ADD CONSTRAINT inbox_follow_ups_stop_check CHECK (stop_reason IN (${list(INBOX_FOLLOW_UP_STOPS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT count(*) AS n FROM inbox_follow_ups WHERE stop_reason = $1`,
      [ADDED],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Follow-ups were stopped by a booking; reverting would refuse them.');
    }
    await queryRunner.query(`
      ALTER TABLE inbox_follow_ups
        DROP CONSTRAINT inbox_follow_ups_stop_check,
        ADD CONSTRAINT inbox_follow_ups_stop_check CHECK (stop_reason IN (${list(PRE_BOOKING_STOPS)}))
    `);
    await queryRunner.query(`ALTER TABLE inbox_thread_activity DROP COLUMN customer_booked_at`);
  }
}
