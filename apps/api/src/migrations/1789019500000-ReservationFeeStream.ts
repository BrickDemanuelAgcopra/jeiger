/**
 * A fee stream and a ledger type for reservation fees (TASK-330 · `RST-8`,
 * PRD §12 q1518): `reservation_fee`, the platform's share of a no-show or
 * late-cancellation fee, and the `reservation_fee` transaction a venue's staff
 * member raises against a guest's held card.
 *
 * `DonationFeeStream`'s shape: the three CHECKs are re-created from the live
 * catalogues, which only ever widens them. No `fee_schedule` row is written —
 * the rate is the owner's, and with no row nothing can be charged.
 */

import { FEE_STREAMS, TRANSACTION_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

const PRE_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'reservation_fee');
const PRE_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'reservation_fee');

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

export class ReservationFeeStream1789019500000 implements MigrationInterface {
  name = 'ReservationFeeStream1789019500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'reservation_fee')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'reservation_fee' OR type = 'reservation_fee') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: reservation_fee rows exist.');
    }
    await writeChecks(queryRunner, PRE_STREAMS, PRE_TYPES);
  }
}
