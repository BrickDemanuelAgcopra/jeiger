/**
 * TASK-132 · `CS-1`, `CS-3`, `EVT-7` · PRD §12 q1235.
 *
 * `event_cost_shares.planned_headcount` — how many people the organizer
 * expects, themself included, so a Meetup's cost share can show the estimated
 * cost per person before anybody is invited. A planning figure: Send splits the
 * bill over the invited list, never over this.
 *
 * **Additive and nullable**, so the release before this one (which neither
 * reads nor writes it) runs unchanged against it: `helm rollback` runs no
 * migration (CLAUDE.md, ADR-046). The CHECK holds the floor the contract does
 * (the organizer and one other person); the ceiling is `event.max_participants`,
 * a `config` row, so it is the service's to hold, not the table's.
 *
 * `down` drops the column: a headcount is a planning figure, never a record.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CostSharePlannedHeadcount1789012200000 implements MigrationInterface {
  name = 'CostSharePlannedHeadcount1789012200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_cost_shares
        ADD COLUMN planned_headcount smallint,
        ADD CONSTRAINT event_cost_shares_planned_headcount_check
          CHECK (planned_headcount IS NULL OR planned_headcount >= 2)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE event_cost_shares
        DROP CONSTRAINT event_cost_shares_planned_headcount_check,
        DROP COLUMN planned_headcount
    `);
  }
}
