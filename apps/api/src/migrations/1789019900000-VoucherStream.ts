/**
 * `voucher_fee` and `voucher` (TASK-338 · `PAY-4`): the fee stream and the
 * ledger type of a merchant voucher. `ReservationFeeStream`'s shape.
 */

import { FEE_STREAMS, TRANSACTION_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

const PRE_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'voucher_fee');
const PRE_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'voucher');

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

export class VoucherStream1789019900000 implements MigrationInterface {
  name = 'VoucherStream1789019900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'voucher_fee')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'voucher_fee' OR type = 'voucher') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: voucher rows exist.');
    }
    await writeChecks(queryRunner, PRE_STREAMS, PRE_TYPES);
  }
}
