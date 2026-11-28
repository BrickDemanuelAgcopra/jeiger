/**
 * Table tennis team ties stored and scored — TASK-245b (`TRN-3`, `TRN-7`,
 * `TRN-10`; PDD §8.14, PRD §12 q1376, q1440–q1443).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_audit_action_check` | re-created from `TOURNAMENT_AUDIT_ACTIONS` (adds `tie_rubber_recorded`) |
 * | `tournament_tie_rubbers` | new: one row per rubber of a tie — its index in the division's system, outcome, games and winner — **append-only** by trigger (erasure may only forget `actor_user_id`), `(match_id, rubber)` once |
 *
 * A tie is an ordinary `tournament_matches` row of a table tennis team
 * division (q1441): its rubbers are rows of their own, recorded one at a time in
 * the system's order, and the tie's result (the rubbers each team won, one
 * `{a, b}` row) is reported through the normal match path once a team holds a
 * majority — so confirmation, advancement, rulings and corrections are the
 * match's. The division's system lives in `format_settings` jsonb (`teamTie`).
 *
 * **Backward-compatible with the release before.** A widened CHECK and a table
 * it never reads. After a `helm rollback` that release still lists a team-tie
 * division, which its strict client views refuse to parse (as for every new
 * format setting, q1378); `tournaments_team_ties` ships off. `down` refuses while
 * a rubber or an audit row of the new act exists, and otherwise restores the
 * catalogue of TASK-248b's release.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MATCH_OUTCOMES, TOURNAMENT_AUDIT_ACTIONS } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: readonly string[] = ['tie_rubber_recorded'];
const R5_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.includes(action),
);

/** The columns erasure must leave as they were when it forgets who recorded a rubber. */
const KEPT = ['id', 'match_id', 'rubber', 'outcome', 'games', 'winner_side', 'created_at'];

export class TournamentTeamTies1789016000000 implements MigrationInterface {
  name = 'TournamentTeamTies1789016000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(
      `CREATE TABLE tournament_tie_rubbers (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         match_id uuid NOT NULL REFERENCES tournament_matches (id),
         rubber int NOT NULL,
         outcome text NOT NULL,
         games jsonb NOT NULL DEFAULT '[]'::jsonb,
         winner_side text NOT NULL,
         actor_user_id uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_tie_rubbers_once UNIQUE (match_id, rubber),
         CONSTRAINT tournament_tie_rubbers_rubber_check CHECK (rubber >= 0 AND rubber < 9),
         CONSTRAINT tournament_tie_rubbers_outcome_check CHECK (outcome IN (${list(MATCH_OUTCOMES)})),
         CONSTRAINT tournament_tie_rubbers_side_check CHECK (winner_side IN ('a', 'b')),
         CONSTRAINT tournament_tie_rubbers_games_check CHECK (jsonb_typeof(games) = 'array')
       )`,
    );
    const kept = KEPT.map((column) => `NEW.${column}`).join(', ');
    const was = KEPT.map((column) => `OLD.${column}`).join(', ');
    await queryRunner.query(
      `CREATE FUNCTION tournament_tie_rubbers_append_only() RETURNS trigger AS $$
       BEGIN
         IF TG_OP = 'UPDATE' AND NEW.actor_user_id IS NULL
            AND ROW(${kept}) IS NOT DISTINCT FROM ROW(${was}) THEN
           RETURN NEW;
         END IF;
         RAISE EXCEPTION 'tournament_tie_rubbers is append-only' USING ERRCODE = '0A000';
       END;
       $$ LANGUAGE plpgsql`,
    );
    await queryRunner.query(
      `CREATE TRIGGER tournament_tie_rubbers_no_change BEFORE UPDATE OR DELETE ON tournament_tie_rubbers
       FOR EACH ROW EXECUTE FUNCTION tournament_tie_rubbers_append_only()`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_tie_rubbers_actor_idx ON tournament_tie_rubbers (actor_user_id)
        WHERE actor_user_id IS NOT NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_tie_rubbers)
            + (SELECT count(*) FROM tournament_audit WHERE action = ANY($1::text[])) AS n`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error('Team-tie rubbers or their audit rows exist; reverting would orphan them.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_tie_rubbers`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS tournament_tie_rubbers_append_only()`);
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(R5_AUDIT_ACTIONS)}))
    `);
  }
}
