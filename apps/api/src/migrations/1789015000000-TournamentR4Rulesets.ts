/**
 * The golf and bowling rulesets, published — TASK-247a (`TRN-2`, `TRN-10`; PRD
 * §12 q1389, q1392, q1395, q1403).
 *
 * TASK-247 shipped the two sports' schemas and presets but seeded nothing: the
 * release before it parsed every listed ruleset with a strict union that had no
 * golf or bowling branch (nor the `aggregate` format), so a seeded row would
 * have broken `GET /admin/tournament-rulesets` after a `helm rollback`. This
 * migration ships one release later, when the release before (TASK-247's)
 * already parses all four — q1377's rule, as `1789014500000-TournamentR2Rulesets`
 * and `1789014900000-TournamentR3Rulesets` applied it.
 *
 * | key | version | from |
 * |---|---|---|
 * | `golf_whs_2024` | 1 | `GOLF_WHS_2024_PRESET` |
 * | `golf_scramble_whs_2024` | 1 | `GOLF_SCRAMBLE_WHS_2024_PRESET` |
 * | `bowling_usbc_2026` | 1 | `BOWLING_USBC_2026_PRESET` |
 * | `bowling_baker_2026` | 1 | `BOWLING_BAKER_2026_PRESET` |
 *
 * Each is inserted `published` with `created_by` NULL (the platform wrote it),
 * `ON CONFLICT (key, version) DO NOTHING` — an administrator who already created
 * one of these keys from the preset keeps their row. The presets name only the
 * `aggregate` format and the fields TASK-247's schemas know (no match play,
 * four-ball or summed-team field: those are TASK-247b's, q1405, q1406).
 *
 * The task named lane 17890147xxxxx; 1789014800000 (TASK-248) and
 * 1789014900000 (TASK-246a) had landed by then, so the timestamp sorts after
 * every existing migration instead.
 *
 * **Backward-compatible with the release before**: four rows its union parses.
 * `down` removes only the rows this migration wrote — the platform's
 * (`created_by` NULL, the seeded name), at version 1 — and only while no
 * tournament plays under them; a published ruleset refuses DELETE by trigger,
 * so the trigger is disabled for that one statement.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BOWLING_BAKER_2026_PRESET,
  BOWLING_USBC_2026_PRESET,
  GOLF_SCRAMBLE_WHS_2024_PRESET,
  GOLF_WHS_2024_PRESET,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

const SEEDS = [
  {
    key: 'golf_whs_2024',
    name: 'World Handicap System 2024 stroke play',
    settings: GOLF_WHS_2024_PRESET,
  },
  {
    key: 'golf_scramble_whs_2024',
    name: 'World Handicap System 2024 scramble',
    settings: GOLF_SCRAMBLE_WHS_2024_PRESET,
  },
  {
    key: 'bowling_usbc_2026',
    name: 'USBC 2026 handicap singles',
    settings: BOWLING_USBC_2026_PRESET,
  },
  {
    key: 'bowling_baker_2026',
    name: 'USBC 2026 Baker team',
    settings: BOWLING_BAKER_2026_PRESET,
  },
] as const;

export class TournamentR4Rulesets1789015000000 implements MigrationInterface {
  name = 'TournamentR4Rulesets1789015000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const seed of SEEDS) {
      // oxlint-disable-next-line no-await-in-loop -- four rows, in order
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
        // oxlint-disable-next-line no-await-in-loop -- four rows, in order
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
