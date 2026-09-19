/**
 * `fee_schedule` and `transactions` learn `ad_cpm` (P79 · TASK-079; ADR-087).
 *
 * Feature map §26 sells "CPM/CPC", and a CPM bid is checked against its own
 * floor and ceiling — the `min`/`max` of an `ad_cpm` row, the twin of the
 * `ad_cpc` stream P26 catalogued. Both constraints that name the streams are
 * built from the live catalogue, and the P75 rule holds: a CHECK written from
 * `${list(X)}` never widens on a database created earlier, so the catalogue
 * change is this migration.
 *
 * Its own file, apart from `CreateAds`, so a suite that applies the commerce
 * tables need not apply the ads tables.
 */

import { FEE_STREAMS } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The streams before this migration, for `down`. */
const PRE_P79_STREAMS = FEE_STREAMS.filter((stream) => stream !== 'ad_cpm');

async function writeStreamChecks(
  queryRunner: QueryRunner,
  streams: readonly string[],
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
}

export class AdsFeeStreams1789006010000 implements MigrationInterface {
  name = 'AdsFeeStreams1789006010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeStreamChecks(queryRunner, FEE_STREAMS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM fee_schedule WHERE stream = 'ad_cpm')
            + (SELECT count(*) FROM transactions WHERE stream = 'ad_cpm') AS n`,
    )) as { n: string }[];
    if (Number(rows[0]?.n ?? 0) > 0) {
      // Fee rows are never edited and transactions are the ledger.
      throw new Error('Refusing to revert: rows on the ad_cpm stream exist.');
    }
    await writeStreamChecks(queryRunner, PRE_P79_STREAMS);
  }
}
