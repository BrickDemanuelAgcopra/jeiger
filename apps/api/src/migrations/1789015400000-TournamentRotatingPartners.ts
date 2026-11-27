/**
 * Rotating-partner divisions stored and scored — TASK-248a (`TRN-3`; PDD §8.14,
 * PRD §12 q1399, q1420).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_divisions_format_check` | re-created from `TOURNAMENT_FORMATS` (adds `rotating_partners`) |
 * | `tournament_stages_kind_check` | re-created from `TOURNAMENT_STAGE_KINDS` (adds `rotating_partners`) |
 * | `tournament_audit_action_check` | re-created from `TOURNAMENT_AUDIT_ACTIONS` (adds `rotating_round_paired`) |
 * | `tournament_match_partners` | new: the second player of each side of a game of four — `(match_id, side)` once, the entry beside the match's `entry_a`/`entry_b` |
 *
 * A game of four is an ordinary `tournament_matches` row whose entries are each
 * team's first player (q1420), so every match path — report, confirm, dispute,
 * ruling, correction, offline replay — scores it unchanged; the partners are
 * rows of their own, keyed by the match, and leave with it. A rotating-partner
 * division's rounds and courts live in `format_settings` jsonb (`rotating`), its
 * stage's progress (rounds generated, sit-outs) in `tournament_stages.settings`.
 *
 * **Backward-compatible with the release before.** Widened CHECKs and a table
 * it never reads. After a `helm rollback` that release still lists a rotating
 * division and its matches, which its strict client views refuse to parse — as
 * for every new format (q1378); `tournaments_rotating` ships off. `down` refuses
 * while a rotating division, stage, partner row or audit row of the new act
 * exists, and otherwise restores the catalogues of TASK-247d's release.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  TOURNAMENT_AUDIT_ACTIONS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_STAGE_KINDS,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: readonly string[] = ['rotating_round_paired'];
const R5_FORMATS = TOURNAMENT_FORMATS.filter((format) => format !== 'rotating_partners');
const R5_STAGE_KINDS = TOURNAMENT_STAGE_KINDS.filter((kind) => kind !== 'rotating_partners');
const R5_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.includes(action),
);

export class TournamentRotatingPartners1789015400000 implements MigrationInterface {
  name = 'TournamentRotatingPartners1789015400000';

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
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(
      `CREATE TABLE tournament_match_partners (
         match_id uuid NOT NULL REFERENCES tournament_matches (id) ON DELETE CASCADE,
         side text NOT NULL,
         entry_id uuid NOT NULL REFERENCES tournament_entries (id) ON DELETE CASCADE,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_match_partners_pkey PRIMARY KEY (match_id, side),
         CONSTRAINT tournament_match_partners_side_check CHECK (side IN ('a', 'b'))
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_match_partners_entry_idx ON tournament_match_partners (entry_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_divisions WHERE format = 'rotating_partners')
            + (SELECT count(*) FROM tournament_stages WHERE kind = 'rotating_partners')
            + (SELECT count(*) FROM tournament_match_partners)
            + (SELECT count(*) FROM tournament_audit WHERE action = ANY($1::text[])) AS n`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error(
        'Rotating-partner divisions, their games or their audit rows exist; reverting would orphan them.',
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_match_partners`);
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(R5_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_stages
        DROP CONSTRAINT tournament_stages_kind_check,
        ADD CONSTRAINT tournament_stages_kind_check CHECK (kind IN (${list(R5_STAGE_KINDS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(R5_FORMATS)}))
    `);
  }
}
