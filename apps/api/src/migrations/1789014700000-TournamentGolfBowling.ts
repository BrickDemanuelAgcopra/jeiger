/**
 * Golf and bowling: aggregate divisions, cards and the stepladder — TASK-247
 * (`TRN-3`, `TRN-10`; PDD §8.14, PRD §12 q1387–q1395).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_divisions_format_check` | re-created from `TOURNAMENT_FORMATS` (adds `aggregate`) |
 * | `tournament_audit_action_check` | re-created from `TOURNAMENT_AUDIT_ACTIONS` (adds the five aggregate acts) |
 * | `tournament_divisions.course` | new, nullable jsonb: a golf division's tee (`GolfCourseSchema`) |
 * | `tournament_scorecards` | new: one card per entry per round — its start (tee time and hole, or squad and lane pair), its handicap inputs as entered and its scores |
 * | `tournament_stepladders` | new: a bowling division's stepladder final — the finalists frozen in seed order, their handicaps, and the games bowled |
 *
 * A card's `scores` are golf strokes per hole (0 = no score returned) or
 * bowling game totals (0–300), `NULL` where nothing is entered yet; its
 * `handicaps` jsonb is what the players entered (a Handicap Index with source
 * and date — JEIGER never issues one, q1356 — or a bowling average with its
 * games). Leaderboards are computed on read, never stored. A card is written
 * by a conditional `UPDATE … WHERE version = $n`, so two scorers never
 * overwrite each other unseen.
 *
 * **Backward-compatible with the release before.** Widened CHECKs, a nullable
 * column and two tables it never reads. Nothing is seeded (q1395: the presets
 * ship one release later, TASK-247a). `down` refuses while an aggregate
 * division, a card or a stepladder exists, and otherwise restores the R3
 * catalogues and drops what `up` added.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TOURNAMENT_AUDIT_ACTIONS, TOURNAMENT_FORMATS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: readonly string[] = [
  'course_set',
  'start_list_set',
  'scorecard_recorded',
  'stepladder_seeded',
  'stepladder_game_recorded',
];
const R3_FORMATS = TOURNAMENT_FORMATS.filter((format) => format !== 'aggregate');
const R3_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.includes(action),
);

export class TournamentGolfBowling1789014700000 implements MigrationInterface {
  name = 'TournamentGolfBowling1789014700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(TOURNAMENT_FORMATS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        ADD COLUMN course jsonb,
        ADD CONSTRAINT tournament_divisions_course_check
          CHECK (course IS NULL OR jsonb_typeof(course) = 'object')
    `);
    await queryRunner.query(
      `CREATE TABLE tournament_scorecards (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         division_id uuid NOT NULL REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         entry_id uuid NOT NULL REFERENCES tournament_entries (id) ON DELETE CASCADE,
         round smallint NOT NULL,
         starts_at timestamptz,
         start_hole smallint,
         group_no smallint,
         squad smallint,
         lane smallint,
         scores smallint[] NOT NULL DEFAULT '{}',
         handicaps jsonb NOT NULL DEFAULT '[]'::jsonb,
         version int NOT NULL DEFAULT 0,
         recorded_by uuid,
         recorded_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_scorecards_round_check CHECK (round BETWEEN 1 AND 4),
         CONSTRAINT tournament_scorecards_start_hole_check CHECK (start_hole BETWEEN 1 AND 18),
         CONSTRAINT tournament_scorecards_group_check CHECK (group_no >= 1),
         CONSTRAINT tournament_scorecards_squad_check CHECK (squad >= 1),
         CONSTRAINT tournament_scorecards_lane_check CHECK (lane >= 1),
         CONSTRAINT tournament_scorecards_scores_check
           CHECK (cardinality(scores) <= 18 AND 0 <= ALL (scores) AND 300 >= ALL (scores)),
         CONSTRAINT tournament_scorecards_handicaps_check CHECK (jsonb_typeof(handicaps) = 'array'),
         CONSTRAINT tournament_scorecards_version_check CHECK (version >= 0),
         CONSTRAINT tournament_scorecards_entry_round_key UNIQUE (entry_id, round)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_scorecards_division_idx ON tournament_scorecards (division_id, round)`,
    );
    await queryRunner.query(
      `CREATE TABLE tournament_stepladders (
         division_id uuid PRIMARY KEY REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         finalists uuid[] NOT NULL,
         handicaps int[] NOT NULL,
         games jsonb NOT NULL DEFAULT '[]'::jsonb,
         version int NOT NULL DEFAULT 0,
         created_by uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_stepladders_finalists_check
           CHECK (cardinality(finalists) BETWEEN 2 AND 5
             AND cardinality(handicaps) = cardinality(finalists)),
         CONSTRAINT tournament_stepladders_games_check CHECK (jsonb_typeof(games) = 'array'),
         CONSTRAINT tournament_stepladders_version_check CHECK (version >= 0)
       )`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_divisions WHERE format = 'aggregate')
            + (SELECT count(*) FROM tournament_scorecards)
            + (SELECT count(*) FROM tournament_stepladders)
            + (SELECT count(*) FROM tournament_audit WHERE action = ANY($1::text[])) AS n`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error(
        'Golf or bowling divisions, cards or their audit rows exist; reverting would orphan them.',
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_stepladders`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_scorecards`);
    await queryRunner.query(
      `ALTER TABLE tournament_divisions
         DROP CONSTRAINT IF EXISTS tournament_divisions_course_check,
         DROP COLUMN IF EXISTS course`,
    );
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(R3_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(R3_FORMATS)}))
    `);
  }
}
