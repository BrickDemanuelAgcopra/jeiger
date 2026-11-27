/**
 * The golf match-play and summed bowling team rulesets, published — TASK-247c
 * (`TRN-2`, `TRN-10`; PRD §12 q1377, q1408, q1411, q1413, q1414).
 *
 * TASK-247b shipped `matchPlay` (golf) and `teamFormat: 'summed'` (bowling) as
 * optional ruleset fields and seeded nothing: the release before it parsed
 * every listed ruleset with a strict schema that has neither field, so a seeded
 * row would have broken `GET /admin/tournament-rulesets` after a `helm
 * rollback`. This migration ships one release later, when the release before
 * (TASK-247b's) already parses both — q1377's rule, as
 * `1789015000000-TournamentR4Rulesets` applied it.
 *
 * | key | version | from |
 * |---|---|---|
 * | `golf_match_play_whs_2024` | 1 | `GOLF_MATCH_PLAY_WHS_2024_PRESET` |
 * | `bowling_summed_team_2026` | 1 | `BOWLING_SUMMED_TEAM_2026_PRESET` |
 *
 * Each is inserted `published` with `created_by` NULL (the platform wrote it),
 * `ON CONFLICT (key, version) DO NOTHING` — an administrator who already created
 * one of these keys keeps their row. The presets name only TASK-247b's fields
 * (`matchPlay`, `single_elimination` for golf, `doubles`, `teamFormat`) — never
 * TASK-247c's four-ball stroke play (`four_ball_stroke`,
 * `fourBallStrokeAllowancePercent`), whose preset waits a release (TASK-247d).
 *
 * **Backward-compatible with the release before**: two rows its schemas parse.
 * `down` removes only the rows this migration wrote — the platform's
 * (`created_by` NULL, the seeded name), at version 1 — and only while no
 * tournament plays under them; a published ruleset refuses DELETE by trigger,
 * so the trigger is disabled for that one statement.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BOWLING_SUMMED_TEAM_2026_PRESET,
  GOLF_MATCH_PLAY_WHS_2024_PRESET,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

const SEEDS = [
  {
    key: 'golf_match_play_whs_2024',
    name: 'World Handicap System 2024 match play',
    settings: GOLF_MATCH_PLAY_WHS_2024_PRESET,
  },
  {
    key: 'bowling_summed_team_2026',
    name: 'USBC 2026 team, summed series',
    settings: BOWLING_SUMMED_TEAM_2026_PRESET,
  },
] as const;

export class TournamentR5Rulesets1789015200000 implements MigrationInterface {
  name = 'TournamentR5Rulesets1789015200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const seed of SEEDS) {
      // oxlint-disable-next-line no-await-in-loop -- two rows, in order
      await queryRunner.query(
        `INSERT INTO tournament_rulesets (sport, key, version, name, settings, status, published_at)
         VALUES ($1, $2, 1, $3, $4::jsonb, 'published', now())
         ON CONFLICT (key, version) DO NOTHING`,
        [seed.settings.sport, seed.key, seed.name, JSON.stringify(seed.settings)],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tournament_rulesets DISABLE TRIGGER tournament_rulesets_no_change`,
    );
    try {
      for (const seed of SEEDS) {
        // oxlint-disable-next-line no-await-in-loop -- two rows, in order
        await queryRunner.query(
          `DELETE FROM tournament_rulesets r
            WHERE r.key = $1 AND r.version = 1 AND r.name = $2 AND r.created_by IS NULL
              AND NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.ruleset_id = r.id)`,
          [seed.key, seed.name],
        );
      }
    } finally {
      await queryRunner.query(
        `ALTER TABLE tournament_rulesets ENABLE TRIGGER tournament_rulesets_no_change`,
      );
    }
  }
}
