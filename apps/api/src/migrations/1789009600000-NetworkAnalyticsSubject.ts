/**
 * `analytics_facts` learns the `network` subject (P100c · `NET-1`, `ANA-1`;
 * §27 "member analytics").
 *
 * The P75 rule, as in `ReceptionistAnalyticsSource`: a CHECK built from
 * `${list(X)}` never widens on a database created earlier, so each catalogue
 * change is a migration that drops and re-adds the constraint from the
 * catalogue.
 */

import { ANALYTICS_SUBJECT_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The catalogue before this migration, for `down`. */
const PRE_P100_SUBJECTS = ANALYTICS_SUBJECT_TYPES.filter((subject) => subject !== 'network');

async function writeCheck(queryRunner: QueryRunner, subjects: readonly string[]): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE analytics_facts
      DROP CONSTRAINT analytics_facts_subject_type_check,
      ADD CONSTRAINT analytics_facts_subject_type_check CHECK (subject_type IN (${list(subjects)}))
  `);
}

export class NetworkAnalyticsSubject1789009600000 implements MigrationInterface {
  name = 'NetworkAnalyticsSubject1789009600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeCheck(queryRunner, ANALYTICS_SUBJECT_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Facts are recomputed from the owners' rows every night, so a network's
    // may simply go with the subject.
    await queryRunner.query(`DELETE FROM analytics_facts WHERE subject_type = 'network'`);
    await writeCheck(queryRunner, PRE_P100_SUBJECTS);
  }
}
