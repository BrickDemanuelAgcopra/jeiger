/**
 * Venues, spaces and courts say Open, Fully booked or Temporarily closed —
 * TASK-275 (`BIZ-3`, PRD §12 q1491).
 *
 * | object | change |
 * |---|---|
 * | `products_stock_status_check` | re-created from `STOCK_STATUSES` (adds the six `BOOKING_STOCK_STATUSES`) |
 *
 * **Backward-compatible with the release before.** A widened CHECK; no row is
 * rewritten, so every product keeps the status it has until its business
 * saves it. After a `helm rollback` a product already saved with a booking
 * status is one the release before cannot parse (its strict enum), the
 * accepted cost of every new catalogue value (q1378). `down` refuses while a
 * product carries one, and otherwise restores the four goods statuses.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { BOOKING_STOCK_STATUSES, STOCK_STATUSES } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

/** The four statuses of the release before. */
const PRE_275_STOCK_STATUSES: readonly string[] = STOCK_STATUSES.filter(
  (status) => !(BOOKING_STOCK_STATUSES as readonly string[]).includes(status),
);

export class BookingStockStatuses1789017700000 implements MigrationInterface {
  name = 'BookingStockStatuses1789017700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
        DROP CONSTRAINT products_stock_status_check,
        ADD CONSTRAINT products_stock_status_check CHECK (stock_status IN (${list(STOCK_STATUSES)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT count(*) AS n FROM products WHERE stock_status = ANY($1::text[])`,
      [[...BOOKING_STOCK_STATUSES]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Products carry a booking stock status; reverting would refuse their rows.');
    }
    await queryRunner.query(`
      ALTER TABLE products
        DROP CONSTRAINT products_stock_status_check,
        ADD CONSTRAINT products_stock_status_check CHECK (stock_status IN (${list(PRE_275_STOCK_STATUSES)}))
    `);
  }
}
