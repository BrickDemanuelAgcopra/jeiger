/**
 * `analytics_facts` and `analytics_rollup_runs` learn the `receptionist` source
 * (P99a · `AIP-1`; §34 `receptionist.calls`, `receptionist.call_minutes`).
 *
 * The P75 rule, as in `OrderingFeeStream`: a CHECK built from `${list(X)}`
 * never widens on a database created earlier, so each catalogue change is a
 * migration that drops and re-adds the constraint from the catalogue.
 */

import { ANALYTICS_SOURCES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The catalogue before this migration, for `down`. */
const PRE_P99_SOURCES = ANALYTICS_SOURCES.filter((source) => source !== 'receptionist');

async function writeChecks(queryRunner: QueryRunner, sources: readonly string[]): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE analytics_facts
      DROP CONSTRAINT analytics_facts_source_check,
      ADD CONSTRAINT analytics_facts_source_check CHECK (source IN (${list(sources)}))
  `);
  await queryRunner.query(`
    ALTER TABLE analytics_rollup_runs
      DROP CONSTRAINT analytics_rollup_runs_source_check,
      ADD CONSTRAINT analytics_rollup_runs_source_check CHECK (source IN (${list(sources)}))
  `);
}

export class ReceptionistAnalyticsSource1789009220000 implements MigrationInterface {
  name = 'ReceptionistAnalyticsSource1789009220000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeChecks(queryRunner, ANALYTICS_SOURCES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Facts are recomputed from the owners' rows every night, so the
    // receptionist's may simply go with the source.
    await queryRunner.query(`DELETE FROM analytics_facts WHERE source = 'receptionist'`);
    await queryRunner.query(`DELETE FROM analytics_rollup_runs WHERE source = 'receptionist'`);
    await writeChecks(queryRunner, PRE_P99_SOURCES);
  }
}
