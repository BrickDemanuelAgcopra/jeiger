/**
 * TASK-230 · `CS-3` · PRD §12 q1343.
 *
 * `event_cost_shares.other_cost_minor`: what the organizer expects to spend
 * beyond the venue and the Theme products (a taxi, a cake), in the event's
 * currency. The estimate's total is the venue, plus each product's price times
 * its quantity, plus this (owner, 2026-11-08). It also counts as the
 * organizer's own figure when a price could not be read, the way the override
 * does.
 *
 * **Additive and nullable**, so the release before this one (which neither
 * reads nor writes it) runs unchanged against it: `helm rollback` runs no
 * migration (CLAUDE.md, ADR-046).
 *
 * `down` drops the column.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CostShareOtherCosts1789012870000 implements MigrationInterface {
  name = 'CostShareOtherCosts1789012870000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_cost_shares
        ADD COLUMN other_cost_minor bigint,
        ADD CONSTRAINT event_cost_shares_other_cost_minor_check
          CHECK (other_cost_minor IS NULL OR other_cost_minor >= 0)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_cost_shares
        DROP CONSTRAINT event_cost_shares_other_cost_minor_check,
        DROP COLUMN other_cost_minor
    `);
  }
}
