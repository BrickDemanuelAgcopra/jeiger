/**
 * The tennis and table tennis rulesets, published — TASK-245a (`TRN-2`,
 * `TRN-10`; PRD §12 q1377).
 *
 * TASK-245 shipped the two sports' schemas and presets but seeded nothing: the
 * release before it parsed every listed ruleset with a strict union that had no
 * tennis or table tennis branch, so a seeded row would have broken
 * `GET /admin/tournament-rulesets` after a `helm rollback`. This migration ships
 * one release later, when the release before (TASK-245's) already parses both.
 *
 * | key | version | from |
 * |---|---|---|
 * | `tennis_usta_fac_2025` | 1 | `TENNIS_USTA_FAC_2025_PRESET` |
 * | `table_tennis_ittf_2026` | 1 | `TABLE_TENNIS_ITTF_2026_PRESET` |
 *
 * Both are inserted `published` with `created_by` NULL (the platform wrote
 * them), `ON CONFLICT (key, version) DO NOTHING` — an administrator who already
 * created either key from the preset keeps their row. The presets name only the
 * R1 formats, never `double_elimination` (q1378): a row naming it would not
 * parse in the release before this one.
 *
 * **Backward-compatible with the release before**: two rows its union parses.
 * `down` removes only the rows this migration wrote — the platform's
 * (`created_by` NULL, the seeded name), at version 1 — and only while no
 * tournament plays under them; a published ruleset refuses DELETE by trigger,
 * so the trigger is disabled for that one statement.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { TABLE_TENNIS_ITTF_2026_PRESET, TENNIS_USTA_FAC_2025_PRESET } from '@jeiger/contracts';

// Nothing but the class is exported: TypeORM loads every exported function of
// a migration file as a migration.

const SEEDS = [
  {
    key: 'tennis_usta_fac_2025',
    name: 'USTA Friend at Court 2025',
    settings: TENNIS_USTA_FAC_2025_PRESET,
  },
  {
    key: 'table_tennis_ittf_2026',
    name: 'ITTF 2026',
    settings: TABLE_TENNIS_ITTF_2026_PRESET,
  },
] as const;

export class TournamentR2Rulesets1789014500000 implements MigrationInterface {
  name = 'TournamentR2Rulesets1789014500000';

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
