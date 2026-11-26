/**
 * The volleyball and basketball rulesets, published — TASK-246a (`TRN-2`,
 * `TRN-10`; PRD §12 q1386).
 *
 * TASK-246 shipped the two sports' schemas and presets but seeded nothing: the
 * release before it parsed every listed ruleset with a strict union that had no
 * volleyball or basketball branch (nor the four new tiebreak criteria), so a
 * seeded row would have broken `GET /admin/tournament-rulesets` after a
 * `helm rollback`. This migration ships one release later, when the release
 * before (TASK-246's) already parses all four — q1377's rule, as
 * `1789014500000-TournamentR2Rulesets` applied it to the R2 pair.
 *
 * | key | version | from |
 * |---|---|---|
 * | `volleyball_fivb_2025` | 1 | `VOLLEYBALL_FIVB_2025_PRESET` |
 * | `volleyball_usav_2026` | 1 | `VOLLEYBALL_USAV_2026_PRESET` |
 * | `basketball_fiba_2026` | 1 | `BASKETBALL_FIBA_2026_PRESET` |
 * | `basketball_fiba_3x3_2026` | 1 | `BASKETBALL_FIBA_3X3_2026_PRESET` |
 *
 * Each is inserted `published` with `created_by` NULL (the platform wrote it),
 * `ON CONFLICT (key, version) DO NOTHING` — an administrator who already created
 * one of these keys from the preset keeps their row. The presets name only the
 * R1 formats, never `double_elimination` or `aggregate`.
 *
 * The task named lane 17890146xxxxx; 1789014700000 (TASK-247) had landed by
 * then, so the timestamp sorts after every existing migration instead.
 *
 * **Backward-compatible with the release before**: four rows its union parses.
 * `down` removes only the rows this migration wrote — the platform's
 * (`created_by` NULL, the seeded name), at version 1 — and only while no
 * tournament plays under them; a published ruleset refuses DELETE by trigger,
 * so the trigger is disabled for that one statement.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BASKETBALL_FIBA_2026_PRESET,
  BASKETBALL_FIBA_3X3_2026_PRESET,
  VOLLEYBALL_FIVB_2025_PRESET,
  VOLLEYBALL_USAV_2026_PRESET,
} from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

const SEEDS = [
  {
    key: 'volleyball_fivb_2025',
    name: 'FIVB Official Volleyball Rules 2025',
    settings: VOLLEYBALL_FIVB_2025_PRESET,
  },
  {
    key: 'volleyball_usav_2026',
    name: 'USA Volleyball 2026',
    settings: VOLLEYBALL_USAV_2026_PRESET,
  },
  {
    key: 'basketball_fiba_2026',
    name: 'FIBA Basketball 2026',
    settings: BASKETBALL_FIBA_2026_PRESET,
  },
  {
    key: 'basketball_fiba_3x3_2026',
    name: 'FIBA 3x3 2026',
    settings: BASKETBALL_FIBA_3X3_2026_PRESET,
  },
] as const;

export class TournamentR3Rulesets1789014900000 implements MigrationInterface {
  name = 'TournamentR3Rulesets1789014900000';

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
