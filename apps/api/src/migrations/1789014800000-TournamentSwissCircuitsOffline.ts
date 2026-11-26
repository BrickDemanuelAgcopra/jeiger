/**
 * Swiss divisions, season circuits and offline score replay — TASK-248
 * (`TRN-3`, `TRN-6`, `TRN-7`; PDD §8.14, PRD §12 q1396–q1402).
 *
 * ## What changes
 *
 * | object | change |
 * |---|---|
 * | `tournament_divisions_format_check` | re-created from `TOURNAMENT_FORMATS` (adds `swiss`) |
 * | `tournament_stages_kind_check` | re-created from `TOURNAMENT_STAGE_KINDS` (adds `swiss`) |
 * | `tournament_audit_action_check` | re-created from `TOURNAMENT_AUDIT_ACTIONS` (adds `swiss_round_paired`, `offline_score_resolved`) |
 * | `tournament_circuits` | new: an organizer's season — its name, its points schedule (jsonb, `TournamentCircuitPointsSchema`) and the venue league it is played in, if any |
 * | `tournament_circuit_stops` | new: the divisions a circuit links, one row each |
 * | `tournament_offline_scores` | new: every queued score a phone replayed — its client id (unique: the replay's idempotency key), the result and entries it was entered on (`seen_result_id`, `entry_a`, `entry_b`), the report, and what became of it |
 *
 * A Swiss division's rounds, bye score and tie-breaks live in `format_settings`
 * jsonb (`swiss`), and its stage keeps the rounds paired and the byes in its
 * `settings` jsonb — no column. Each round is ordinary `tournament_matches`
 * rows (round = the Swiss round), written when the organizer pairs it.
 *
 * `venue_league_id` has **no foreign key**: `venue_leagues` belongs to the
 * restaurant module, which the tournament module reads through a port only
 * (q1401), and a league's erasure must not cascade into a circuit.
 *
 * **Backward-compatible with the release before.** Widened CHECKs and three
 * tables it never reads. `down` refuses while a Swiss division or stage, a
 * circuit, a queued score or an audit row of the new acts exists, and
 * otherwise restores the R4 catalogues and drops what `up` added.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  TOURNAMENT_AUDIT_ACTIONS,
  TOURNAMENT_FORMATS,
  TOURNAMENT_OFFLINE_CONFLICTS,
  TOURNAMENT_OFFLINE_SCORE_STATUSES,
  TOURNAMENT_STAGE_KINDS,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: readonly string[] = ['swiss_round_paired', 'offline_score_resolved'];
const R4_FORMATS = TOURNAMENT_FORMATS.filter((format) => format !== 'swiss');
const R4_STAGE_KINDS = TOURNAMENT_STAGE_KINDS.filter((kind) => kind !== 'swiss');
const R4_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.includes(action),
);

export class TournamentSwissCircuitsOffline1789014800000 implements MigrationInterface {
  name = 'TournamentSwissCircuitsOffline1789014800000';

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
      `CREATE TABLE tournament_circuits (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         organizer_user_id uuid,
         name text NOT NULL,
         description text,
         points jsonb NOT NULL,
         venue_league_id uuid,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_circuits_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
         CONSTRAINT tournament_circuits_points_check CHECK (jsonb_typeof(points) = 'object')
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_circuits_organizer_idx
         ON tournament_circuits (organizer_user_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE TABLE tournament_circuit_stops (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         circuit_id uuid NOT NULL REFERENCES tournament_circuits (id) ON DELETE CASCADE,
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         division_id uuid NOT NULL REFERENCES tournament_divisions (id) ON DELETE CASCADE,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_circuit_stops_division_key UNIQUE (circuit_id, division_id)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_circuit_stops_division_idx ON tournament_circuit_stops (division_id)`,
    );
    await queryRunner.query(
      `CREATE TABLE tournament_offline_scores (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         tournament_id uuid NOT NULL REFERENCES tournaments (id) ON DELETE CASCADE,
         match_id uuid NOT NULL REFERENCES tournament_matches (id) ON DELETE CASCADE,
         client_id uuid NOT NULL,
         user_id uuid,
         seen_result_id uuid,
         entry_a uuid NOT NULL,
         entry_b uuid NOT NULL,
         report jsonb NOT NULL,
         recorded_at timestamptz NOT NULL,
         status text NOT NULL,
         conflict text,
         resolved_by uuid,
         resolved_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT tournament_offline_scores_status_check CHECK (status IN (${list(TOURNAMENT_OFFLINE_SCORE_STATUSES)})),
         CONSTRAINT tournament_offline_scores_conflict_check CHECK (conflict IN (${list(TOURNAMENT_OFFLINE_CONFLICTS)})),
         CONSTRAINT tournament_offline_scores_conflict_kept_check
           CHECK ((status IN ('applied', 'matched')) = (conflict IS NULL)),
         CONSTRAINT tournament_offline_scores_resolved_check
           CHECK ((status IN ('resolved', 'dismissed')) = (resolved_at IS NOT NULL)),
         CONSTRAINT tournament_offline_scores_report_check CHECK (jsonb_typeof(report) = 'object'),
         CONSTRAINT tournament_offline_scores_client_key UNIQUE (client_id)
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_offline_scores_open_idx
         ON tournament_offline_scores (tournament_id, created_at) WHERE status = 'conflict'`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_offline_scores_user_idx ON tournament_offline_scores (user_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const used = (await queryRunner.query(
      `SELECT (SELECT count(*) FROM tournament_divisions WHERE format = 'swiss')
            + (SELECT count(*) FROM tournament_stages WHERE kind = 'swiss')
            + (SELECT count(*) FROM tournament_circuits)
            + (SELECT count(*) FROM tournament_offline_scores)
            + (SELECT count(*) FROM tournament_audit WHERE action = ANY($1::text[])) AS n`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new Error(
        'Swiss divisions, circuits, queued scores or their audit rows exist; reverting would orphan them.',
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_offline_scores`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_circuit_stops`);
    await queryRunner.query(`DROP TABLE IF EXISTS tournament_circuits`);
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(R4_AUDIT_ACTIONS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_stages
        DROP CONSTRAINT tournament_stages_kind_check,
        ADD CONSTRAINT tournament_stages_kind_check CHECK (kind IN (${list(R4_STAGE_KINDS)}))
    `);
    await queryRunner.query(`
      ALTER TABLE tournament_divisions
        DROP CONSTRAINT tournament_divisions_format_check,
        ADD CONSTRAINT tournament_divisions_format_check CHECK (format IN (${list(R4_FORMATS)}))
    `);
  }
}
