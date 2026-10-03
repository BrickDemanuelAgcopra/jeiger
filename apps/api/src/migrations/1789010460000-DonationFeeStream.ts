/**
 * `fee_schedule` and `transactions` learn `donation_fee`, and `transactions`
 * the `donation` type (P103b · `RSVP-5`; ADR-151).
 *
 * A gift to a fundraising campaign is recorded as a `donation` row whose fee is
 * the donor-side `donation_fee` (PRD §12 q1035). The P75 rule, as in
 * `OrderingFeeStream`: a CHECK built from `${list(X)}` never widens on a
 * database created earlier, so each catalogue change is a migration.
 */

import { FEE_STREAMS, TRANSACTION_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The catalogues before this migration, for `down`. */
const PRE_P103B_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'donation_fee');
const PRE_P103B_TYPES = TRANSACTION_TYPES.filter((type) => type !== 'donation');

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

export class DonationFeeStream1789010460000 implements MigrationInterface {
  name = 'DonationFeeStream1789010460000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, FEE_STREAMS, TRANSACTION_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'donation_fee')
            + (SELECT count(*) FROM transactions
                WHERE stream = 'donation_fee' OR type = 'donation') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: donation_fee or donation rows exist.');
    }
    await writeChecks(queryRunner, PRE_P103B_STREAMS, PRE_P103B_TYPES);
  }
}
