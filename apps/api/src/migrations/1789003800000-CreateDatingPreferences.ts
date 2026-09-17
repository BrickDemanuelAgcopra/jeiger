/**
 * `dating_preferences`, and the nine premium filter fields — P65 · TASK-065
 * (`DATE-2`; feature map §15; PRD §12 q43, q368; ADR-073 §5).
 *
 * One row per account, the basic filters as columns and the advanced ones as
 * `jsonb` keyed by profile-field key (which fields are advanced is the
 * catalogue's `premium` flag, changeable without a migration). No literal age
 * in a CHECK: the adult gate is `eligibility_rules`.
 *
 * The second statement flips `profile_fields.premium` for the nine fields
 * feature map §15 lists as "advanced/premium" — **only on rows no
 * administrator has touched** (`updated_by IS NULL`), the
 * `refreshSeededTemplateCopy` rule: the seed is insert-only, so a database
 * created before P65 has the rows at `false`, and a row an administrator
 * priced is theirs. `down()` restores exactly those rows.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';
import { PREMIUM_FILTER_FIELD_KEYS } from '@jeiger/contracts';

export class CreateDatingPreferences1789003800000 implements MigrationInterface {
  name = 'CreateDatingPreferences1789003800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE dating_preferences (
        user_id                    uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        age_min                    int         NULL,
        age_max                    int         NULL,
        distance_km                int         NULL,
        verified_only              boolean     NOT NULL DEFAULT false,
        languages                  text[]      NOT NULL DEFAULT '{}'::text[],
        similar_interests          boolean     NOT NULL DEFAULT false,
        show_others_when_exhausted boolean     NOT NULL DEFAULT false,
        advanced_json              jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_at                 timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT dating_preferences_age_band_check
          CHECK (age_min IS NULL OR age_max IS NULL OR age_min <= age_max),
        CONSTRAINT dating_preferences_age_range_check
          CHECK ((age_min IS NULL OR age_min BETWEEN 0 AND 120)
                 AND (age_max IS NULL OR age_max BETWEEN 0 AND 120)),
        CONSTRAINT dating_preferences_distance_check
          CHECK (distance_km IS NULL OR distance_km > 0),
        CONSTRAINT dating_preferences_advanced_check
          CHECK (jsonb_typeof(advanced_json) = 'object')
      )
    `);

    await queryRunner.query(
      `UPDATE profile_fields SET premium = true, updated_at = now()
        WHERE key = ANY($1::text[]) AND updated_by IS NULL AND premium = false`,
      [[...PREMIUM_FILTER_FIELD_KEYS]],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE profile_fields SET premium = false, updated_at = now()
        WHERE key = ANY($1::text[]) AND updated_by IS NULL AND premium = true`,
      [[...PREMIUM_FILTER_FIELD_KEYS]],
    );
    await queryRunner.query(`DROP TABLE dating_preferences`);
  }
}
