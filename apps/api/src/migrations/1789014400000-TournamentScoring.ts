/**
 * Scoring, confirmation, disputes and courts — TASK-244d (`TRN-6`, `TRN-7`,
 * `TRN-8`; PDD §8.14 "Scoring", PRD §12 q1370).
 *
 * ## What changes
 *
 * `tournament_matches` gains the accepted result and the scoring clock beside
 * the columns TASK-244b already reserved (`winner_entry`, `court_label`,
 * `scheduled_at`, `version`):
 *
 * | column | what it holds |
 * |---|---|
 * | `winner_side`, `outcome`, `games` | the result the match stands on — reported (awaiting confirmation) or final; standings and advancement read it, the append-only `tournament_results` log says how it got there |
 * | `reported_by_side` | while awaiting confirmation, the side whose player reported (`NULL` when staff did), so that side cannot confirm its own score |
 * | `confirm_due_at` | while awaiting confirmation, when the report confirms itself (`tournament.score_confirm_hours`) — set only in that state, by CHECK |
 * | `ruling_required_at` | a correction recorded on a final match whose change would reach a match that had already started: advancement stops until a director rules |
 * | `schedule_version` | bumped by every court/time change (`TRN-6`: a reschedule is a new version, and its notice is keyed on it) |
 *
 * `tournament_audit` learns five director acts (`TOURNAMENT_AUDIT_ACTIONS`),
 * re-created from the catalogue (the P75 rule), and the five match notices
 * (`events.tournament_*`) are seeded and given their `en` copy.
 *
 * **Backward-compatible with v0.7.67.** Nullable columns and columns with
 * defaults, a CHECK every existing row passes (none is awaiting confirmation —
 * nothing scored before this release), widened CHECKs and indexes; the release
 * before reads `tournament_matches` by named columns and writes none of these.
 * `down` drops the columns and narrows the audit CHECK only while no row uses a
 * new action (the log is append-only); template rows stay (copy is never reversed).
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { MATCH_OUTCOMES, TOURNAMENT_AUDIT_ACTIONS } from '@jeiger/contracts';

import {
  fillTemplatePlaceholders,
  insertTemplateDefaults,
} from '../modules/notification/seed/notification-template-defaults.js';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

/** `'a', 'b'` — written from the catalogue, never by hand. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

const NEW_AUDIT_ACTIONS: ReadonlySet<string> = new Set([
  'match_scheduled',
  'match_called',
  'match_started',
  'result_ruled',
  'result_corrected',
]);
const PRE_244D_AUDIT_ACTIONS = TOURNAMENT_AUDIT_ACTIONS.filter(
  (action) => !NEW_AUDIT_ACTIONS.has(action),
);

const MATCH_TEMPLATE_KEYS = [
  'events.tournament_result_to_confirm',
  'events.tournament_result_disputed',
  'events.tournament_result_final',
  'events.tournament_match_scheduled',
  'events.tournament_match_called',
] as const;

export class TournamentScoring1789014400000 implements MigrationInterface {
  name = 'TournamentScoring1789014400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tournament_matches
         ADD COLUMN winner_side text,
         ADD COLUMN outcome text,
         ADD COLUMN games jsonb NOT NULL DEFAULT '[]'::jsonb,
         ADD COLUMN reported_by_side text,
         ADD COLUMN confirm_due_at timestamptz,
         ADD COLUMN ruling_required_at timestamptz,
         ADD COLUMN schedule_version int NOT NULL DEFAULT 0,
         ADD CONSTRAINT tournament_matches_outcome_check CHECK (outcome IN (${list(MATCH_OUTCOMES)})),
         ADD CONSTRAINT tournament_matches_winner_side_check CHECK (winner_side IN ('a', 'b')),
         ADD CONSTRAINT tournament_matches_reported_side_check CHECK (reported_by_side IN ('a', 'b')),
         ADD CONSTRAINT tournament_matches_confirm_due_check
           CHECK (confirm_due_at IS NULL OR status = 'awaiting_confirmation'),
         ADD CONSTRAINT tournament_matches_schedule_version_check CHECK (schedule_version >= 0),
         ADD CONSTRAINT tournament_matches_court_label_check
           CHECK (court_label IS NULL OR char_length(court_label) BETWEEN 1 AND 60)`,
    );
    // The sweep's backstop: reports past their confirmation deadline.
    await queryRunner.query(
      `CREATE INDEX tournament_matches_confirm_due_idx ON tournament_matches (confirm_due_at)
         WHERE confirm_due_at IS NOT NULL`,
    );
    // "My matches" and the schedule's per-player check look matches up by entry.
    await queryRunner.query(
      `CREATE INDEX tournament_matches_entry_a_idx ON tournament_matches (entry_a)
         WHERE entry_a IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX tournament_matches_entry_b_idx ON tournament_matches (entry_b)
         WHERE entry_b IS NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE tournament_audit
        DROP CONSTRAINT tournament_audit_action_check,
        ADD CONSTRAINT tournament_audit_action_check CHECK (action IN (${list(TOURNAMENT_AUDIT_ACTIONS)}))
    `);
    await insertTemplateDefaults(queryRunner);
    await fillTemplatePlaceholders(queryRunner, [...MATCH_TEMPLATE_KEYS]);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const audit = (await queryRunner.query(
      `SELECT count(*) AS n FROM tournament_audit WHERE action = ANY($1::text[])`,
      [[...NEW_AUDIT_ACTIONS]],
    )) as { n: string }[];
    if (Number(audit[0]?.n ?? 0) === 0) {
      await queryRunner.query(`
        ALTER TABLE tournament_audit
          DROP CONSTRAINT tournament_audit_action_check,
          ADD CONSTRAINT tournament_audit_action_check
            CHECK (action IN (${list(PRE_244D_AUDIT_ACTIONS)}))
      `);
    }
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_matches_entry_b_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_matches_entry_a_idx`);
    await queryRunner.query(`DROP INDEX IF EXISTS tournament_matches_confirm_due_idx`);
    await queryRunner.query(
      `ALTER TABLE tournament_matches
         DROP CONSTRAINT IF EXISTS tournament_matches_court_label_check,
         DROP CONSTRAINT IF EXISTS tournament_matches_schedule_version_check,
         DROP CONSTRAINT IF EXISTS tournament_matches_confirm_due_check,
         DROP CONSTRAINT IF EXISTS tournament_matches_reported_side_check,
         DROP CONSTRAINT IF EXISTS tournament_matches_winner_side_check,
         DROP CONSTRAINT IF EXISTS tournament_matches_outcome_check,
         DROP COLUMN IF EXISTS schedule_version,
         DROP COLUMN IF EXISTS ruling_required_at,
         DROP COLUMN IF EXISTS confirm_due_at,
         DROP COLUMN IF EXISTS reported_by_side,
         DROP COLUMN IF EXISTS games,
         DROP COLUMN IF EXISTS outcome,
         DROP COLUMN IF EXISTS winner_side`,
    );
  }
}
