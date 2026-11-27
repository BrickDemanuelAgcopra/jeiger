/**
 * The golf four-ball stroke play ruleset, published — TASK-247d (`TRN-2`,
 * `TRN-10`; PRD §12 q1377, q1415, q1419).
 *
 * TASK-247c shipped four-ball stroke play as a new competition value
 * (`four_ball_stroke`) and an optional ruleset field
 * (`fourBallStrokeAllowancePercent`) and seeded no preset naming them: the
 * release before it parsed every listed ruleset with a strict schema that has
 * neither, so a seeded row would have broken `GET /admin/tournament-rulesets`
 * after a `helm rollback`. This migration ships one release later, when the
 * release before (TASK-247c's) already parses both — q1377's rule, as
 * `1789015200000-TournamentR5Rulesets` applied it.
 *
 * | key | version | from |
 * |---|---|---|
 * | `golf_four_ball_stroke_whs_2024` | 1 | `GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET` |
 *
 * Inserted `published` with `created_by` NULL (the platform wrote it),
 * `ON CONFLICT (key, version) DO NOTHING` — an administrator who already created
 * the key keeps their row.
 *
 * **Backward-compatible with the release before**: one row its schema parses.
 * `down` removes only the row this migration wrote — the platform's
 * (`created_by` NULL, the seeded name), at version 1 — and only while no
 * tournament plays under it; a published ruleset refuses DELETE by trigger, so
 * the trigger is disabled for that one statement.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

const SEED = {
  key: 'golf_four_ball_stroke_whs_2024',
  name: 'World Handicap System 2024 four-ball stroke play',
  settings: GOLF_FOUR_BALL_STROKE_WHS_2024_PRESET,
} as const;

export class TournamentR6Rulesets1789015300000 implements MigrationInterface {
  name = 'TournamentR6Rulesets1789015300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
       VALUES ($1, $2, 1, $3, $4::jsonb, 'published', now())
       ON CONFLICT (key, version) DO NOTHING`,
      [SEED.settings.sport, SEED.key, SEED.name, JSON.stringify(SEED.settings)],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tournament_rulesets DISABLE TRIGGER tournament_rulesets_no_change`,
    );
    try {
      await queryRunner.query(
        `DELETE FROM tournament_rulesets r
          WHERE r.key = $1 AND r.version = 1 AND r.name = $2 AND r.created_by IS NULL
            AND NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.ruleset_id = r.id)`,
        [SEED.key, SEED.name],
      );
    } finally {
      await queryRunner.query(
        `ALTER TABLE tournament_rulesets ENABLE TRIGGER tournament_rulesets_no_change`,
      );
    }
  }
}
