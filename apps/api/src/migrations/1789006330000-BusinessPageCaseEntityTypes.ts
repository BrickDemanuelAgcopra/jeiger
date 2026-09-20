/**
 * `cases` and `reports` learn `business_post` and `portfolio_album`
 * (P82 · TASK-082a; `PAGE-1`, `TS-1`, `TS-2`).
 *
 * Both constraints that name the entity types are built from the live
 * catalogue — the P75 rule: **a CHECK written from `${list(X)}` never widens on
 * a database created earlier**, so a catalogue change is a migration that
 * rewrites it. Every test database is fresh, so only staging would have found
 * this.
 *
 * Why the catalogue had to grow at all: `trust.action`'s `targetType` is a
 * `CaseEntityType`, so without an entry there is no way to report a business
 * post or a portfolio album and — more importantly — **no way for Trust &
 * Safety to name one in a `remove_content` decision**. Feature map §31 row 1
 * lists seventeen reportable things and neither of these is among them; the
 * alternative the documents allow is "readers report the business, not the
 * post", which loses per-row removal on the one surface a business writes
 * freely. Recorded as PRD §12 q548.
 *
 * Its own file, beside the trust tables, so a suite that applies the page
 * tables need not apply trust's.
 */

import { CASE_ENTITY_TYPES } from '@jeiger/contracts';
import type { MigrationInterface, QueryRunner } from 'typeorm';

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

/** The entity types before this migration, for `down`. */
const PRE_P82_TYPES = CASE_ENTITY_TYPES.filter(
  (type) => type !== 'business_post' && type !== 'portfolio_album',
);

async function writeEntityTypeChecks(
  queryRunner: QueryRunner,
  types: readonly string[],
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE cases
      DROP CONSTRAINT cases_entity_type_check,
      ADD CONSTRAINT cases_entity_type_check CHECK (entity_type IN (${list(types)}))
  `);
  await queryRunner.query(`
    ALTER TABLE reports
      DROP CONSTRAINT reports_entity_type_check,
      ADD CONSTRAINT reports_entity_type_check CHECK (entity_type IN (${list(types)}))
  `);
}

export class BusinessPageCaseEntityTypes1789006330000 implements MigrationInterface {
  name = 'BusinessPageCaseEntityTypes1789006330000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await writeEntityTypeChecks(queryRunner, CASE_ENTITY_TYPES);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Rows naming the two new types would refuse the narrower constraint, which
    // is the correct failure: a down-migration that silently dropped open cases
    // about a business post would lose moderation history.
    await writeEntityTypeChecks(queryRunner, PRE_P82_TYPES);
  }
}
