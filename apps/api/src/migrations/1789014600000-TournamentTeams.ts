/**
 * Team rosters, work teams and shared floors — TASK-246 (`TRN-4`, `TRN-6`,
 * `TRN-10`; PDD §8.14, PRD §12 q1383–q1385).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_entry_members_role_check` | re-created from `TOURNAMENT_MEMBER_ROLES` (adds `coach`) |
 * | `tournament_matches.work_entry_id` | new, nullable: the entry assigned to work (referee) the match; `ON DELETE SET NULL` |
 * | `tournament_matches_work_entry_idx` | new partial index for the entries working a match |
 * | `tournaments.court_groups` | new jsonb, default `[]`: the courts that share one floor (`TournamentCourtGroupsSchema`) |
 *
 * A roster is `tournament_entry_members` rows (`player`, `coach`) under a team
 * entry, so no table is added; the roster bounds are ruleset numbers read from
 * the snapshot.
 *
 * **Backward-compatible with the release before.** A widened CHECK, a nullable
 * column and a defaulted column it never reads or writes. `down` refuses while
 * a coach row or a work assignment exists — narrowing would orphan them — and
 * otherwise restores the R2 catalogue and drops the columns.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_MEMBER_ROLES } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const R2_MEMBER_ROLES = TOURNAMENT_MEMBER_ROLES.filter((role) => role !== 'coach');

export class TournamentTeams1789014600000 implements MigrationInterface {
  name = 'TournamentTeams1789014600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_entry_members
        DROP CONSTRAINT tournament_entry_members_role_check,
        ADD CONSTRAINT tournament_entry_members_role_check CHECK (role IN (${list(TOURNAMENT_MEMBER_ROLES)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_matches
        ADD COLUMN work_entry_id uuid REFERENCES tournament_entries (id) ON DELETE SET NULL
    `);
    await queryRunner.query(
      `CREATE INDEX tournament_matches_work_entry_idx
         ON tournament_matches (work_entry_id) WHERE work_entry_id IS NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE tournaments
        ADD COLUMN court_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD CONSTRAINT tournaments_court_groups_check CHECK (jsonb_typeof(court_groups) = 'array')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_entry_members WHERE role = 'coach')
            + (SELECT count(*) FROM tournament_matches WHERE work_entry_id IS NOT NULL) AS n`,
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Coaches or work-team assignments exist; reverting would orphan them.');
    }
    await queryRunner.query(
      `ALTER TABLE tournaments
         DROP CONSTRAINT IF EXISTS tournaments_court_groups_check,
         DROP COLUMN IF EXISTS court_groups`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_matches_work_entry_idx`);
    await queryRunner.query(`ALTER TABLE tournament_matches DROP COLUMN IF EXISTS work_entry_id`);
    await queryRunner.query(`
      ALTER TABLE tournament_entry_members
        DROP CONSTRAINT tournament_entry_members_role_check,
        ADD CONSTRAINT tournament_entry_members_role_check CHECK (role IN (${list(R2_MEMBER_ROLES)}))
    `);
  }
}
