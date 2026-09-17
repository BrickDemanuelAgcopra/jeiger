/**
 * Turn the candidate index's maintenance on for a database seeded before P65
 * (`DATE-2`; ADR-073 §1; PRD §12 q365).
 *
 * `search.index_rules` ships as a `config` row (`insertConfigDefaults`,
 * `ON CONFLICT DO NOTHING`), and P21 seeded it with `people: false`, back when
 * that cell decided whether a dating profile could answer `/search`. P65 moved
 * that decision into code (`PUBLIC_SEARCH_TYPES`) and made the cell the
 * indexer's maintenance switch, defaulting `true` — but a default reaches a
 * fresh database only. On every database seeded before, the row still says
 * `false`, and a `people` source registered by the dating module would never
 * be maintained: the local `search:reindex people` answered "skipped —
 * disabled" on the first run, which is how this migration came to exist.
 *
 * **Only a row no administrator has touched** (`updated_by IS NULL`) is
 * flipped — the same rule the profile-field premium flip beside this file
 * follows. An administrator who turned an index off keeps it off. `down()`
 * restores exactly those rows. `ConfigStore` caches the row in Redis for
 * `CONFIG_CACHE_TTL_SECONDS`, so the change is visible within that TTL.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MaintainPeopleIndex1789003900000 implements MigrationInterface {
  name = 'MaintainPeopleIndex1789003900000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE config
          SET value_json = jsonb_set(value_json, '{people}', 'true'::jsonb), updated_at = now()
        WHERE key = 'search.index_rules'
          AND scope = 'global'
          AND updated_by IS NULL
          AND value_json->>'people' = 'false'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE config
          SET value_json = jsonb_set(value_json, '{people}', 'false'::jsonb), updated_at = now()
        WHERE key = 'search.index_rules'
          AND scope = 'global'
          AND updated_by IS NULL
          AND value_json->>'people' = 'true'`,
    );
  }
}
