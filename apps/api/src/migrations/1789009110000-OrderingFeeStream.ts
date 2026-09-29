/**
 * `fee_schedule` and `transactions` learn `commission_ordering`, and
 * `transactions` the `order` type (P98a · `RST-3`; ADR-132).
 *
 * Feature map §39 prices "transaction commissions … food ordering/delivery",
 * and an order a provider reports as coming from a JEIGER referral is recorded
 * as an `order` row whose fee is that commission. The P75 rule, as in
 * `AdsFeeStreams`: a CHECK built from `${list(X)}` never widens on a database
 * created earlier, so each catalogue change is a migration.
 */

import { FEE_STREAMS, TRANSACTION_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The catalogues before this migration, for `down`. */
const PRE_P98_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'commission_ordering');
const PRE_P98_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'order');

async function writeChecks(
  queryRunner: QueryRunner,
  streams: readonly string[],
  types: readonly string[],
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE fee_schedule
      DROP CONSTRAINT fee_schedule_stream_check,
      ADD CONSTRAINT fee_schedule_stream_check CHECK (stream IN (${list(streams)}))
  `);
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_stream_check,
      ADD CONSTRAINT transactions_stream_check
        CHECK (stream IS NULL OR stream IN (${list(streams)}))
  `);
  await queryRunner.query(`
    ALTER TABLE transactions
      DROP CONSTRAINT transactions_type_check,
      ADD CONSTRAINT transactions_type_check CHECK (type IN (${list(types)}))
  `);
}

export class OrderingFeeStream1789009110000 implements MigrationInterface {
  name = 'OrderingFeeStream1789009110000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'commission_ordering')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'commission_ordering' OR type = 'order') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: commission_ordering or order rows exist.');
    }
    await writeChecks(queryRunner, PRE_P98_STREAMS, PRE_P98_TYPES);
  }
}
