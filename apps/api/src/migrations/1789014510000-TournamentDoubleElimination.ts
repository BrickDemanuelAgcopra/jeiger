/**
 * Double elimination as a division format — TASK-245a (`TRN-3`; PDD §8.14,
 * PRD §12 q1375).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_divisions_format_check` | re-created from `TOURNAMENT_FORMATS` (adds `double_elimination`) |
 * | `tournament_stages_kind_check` | re-created from `TOURNAMENT_STAGE_KINDS` (adds `double_elimination`) |
 * | `tournament_matches.bracket` | new, nullable: `winners` / `losers` / `grand_final` in a double elimination, `NULL` everywhere else (CHECK from `TOURNAMENT_MATCH_BRACKETS`) |
 * | `tournament_matches_position_key` | re-created with the bracket, so the winners' and losers' round 1 slot 0 are two positions |
 *
 * A double elimination is **one stage**; its matches name their bracket and
 * their winner/loser sources name the bracket they come from (`source_a`,
 * `source_b` jsonb — no column). The grand-final reset is an ordinary match
 * (`grand_final`, round 2) that the seat planner voids or re-opens (q1375).
 * `grandFinalReset` and `seeding` live in `format_settings` jsonb, and the USTA
 * lot's seed in the stage's `settings` (q1374): no column for either.
 *
 * **Backward-compatible with the release before.** Widened CHECKs, a nullable
 * column it never writes (its inserts leave `bracket` NULL, and a NULL bracket
 * keeps the old uniqueness exactly), and an index over the same rows. `down`
 * refuses while any double-elimination draw exists — narrowing would orphan its
 * brackets — and otherwise restores the R1 catalogues and the old index.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  TOURNAMENT_FORMATS,
  TOURNAMENT_MATCH_BRACKETS,
  TOURNAMENT_STAGE_KINDS,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const R1_FORMATS = TOURNAMENT_FORMATS.filter((format) => format !== 'double_elimination');
const R1_STAGE_KINDS = TOURNAMENT_STAGE_KINDS.filter((kind) => kind !== 'double_elimination');

export class TournamentDoubleElimination1789014510000 implements MigrationInterface {
  name = 'TournamentDoubleElimination1789014510000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(TOURNAMENT_FORMATS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_stages
        DROP CONSTRAINT tournament_stages_kind_check,
        ADD CONSTRAINT tournament_stages_kind_check CHECK (kind IN (${list(TOURNAMENT_STAGE_KINDS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_matches
        ADD COLUMN bracket text,
        ADD CONSTRAINT tournament_matches_bracket_check CHECK (bracket IN (${list(TOURNAMENT_MATCH_BRACKETS)}))
    `);
    await queryRunner.query(`DROP INDEX tournament_matches_position_key`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_matches_position_key
         ON tournament_matches (stage_id, COALESCE(pool, -1), COALESCE(bracket, ''), round, slot)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_divisions WHERE format = 'double_elimination')
            + (SELECT count(*) FROM tournament_stages WHERE kind = 'double_elimination')
            + (SELECT count(*) FROM tournament_matches WHERE bracket IS NOT NULL) AS n`,
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error(
        'Double-elimination divisions or draws exist; reverting would orphan their brackets.',
      );
    }
    await queryRunner.query(`DROP INDEX tournament_matches_position_key`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX tournament_matches_position_key
         ON tournament_matches (stage_id, COALESCE(pool, -1), round, slot)`,
    );
    await queryRunner.query(
      `ALTER TABLE tournament_matches
         DROP CONSTRAINT IF EXISTS tournament_matches_bracket_check,
         DROP COLUMN IF EXISTS bracket`,
    );
    await queryRunner.query(`
      ALTER TABLE tournament_stages
        DROP CONSTRAINT tournament_stages_kind_check,
        ADD CONSTRAINT tournament_stages_kind_check CHECK (kind IN (${list(R1_STAGE_KINDS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(R1_FORMATS)}))
    `);
  }
}
