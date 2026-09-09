/**
 * The profile proper — `PROF-1`, `PROF-2`, `PROF-5` (P18 · TASK-018).
 *
 * P11 created `profiles` with Date Mode's two columns and said the other five
 * of PDD §5.2's row belonged here. This adds them, plus the two tables the
 * profile hangs off: `profile_field_values` (PDD §5.2, the dating extension)
 * and `user_badges` (`PROF-5`).
 *
 * Six properties the database establishes, each because the application could
 * not be trusted to on its own:
 *
 * 1. **One answer per person per field.** `profile_field_values`' primary key
 *    is `(user_id, field_id)`. "My interests" is one row holding a list, so two
 *    concurrent saves resolve to one row rather than two that disagree — and
 *    the write can be an upsert with no read in front of it.
 *
 * 2. **An answer cannot outlive its field or its profile.** Both foreign keys
 *    cascade. A `profile_fields` row is never deleted through the API (`key`
 *    and `type` are immutable, so a field is retired with
 *    `status = 'disabled'`), but a catalogue entry removed by a later review
 *    must not leave rows whose `field_id` resolves to nothing.
 *
 * 3. **`completion_pct` is a percentage.** `CHECK (0..100)`, because it is
 *    denormalised — recomputed on write and read by a card that will not
 *    re-derive it — and a denormalised number with no constraint is one bad
 *    write away from rendering "-3% complete" forever.
 *
 * 4. **A home location that is merged away nulls the reference.**
 *    `ON DELETE SET NULL`, not `CASCADE`: `GEO-1` lets an administrator delete
 *    a `locations` row, and a city being cleaned up must not delete the
 *    profiles that named it.
 *
 * 5. **The two closed vocabularies are CHECKs**, written from the contracts
 *    constants so the table and `@jeiger/contracts` cannot drift — the same
 *    arrangement `media` and `profile_fields` have.
 *
 * 6. **A revoked badge keeps its row, and only a revoked one carries a
 *    revocation.** `CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))`,
 *    so "was it ever held" survives an appeal and the two halves of the state
 *    cannot disagree.
 *
 * **The sensitive-field update is conditional, and that is the point.**
 * `SENSITIVE_PROFILE_FIELD_KEYS` now forces `visibility_default = 'hidden'` in
 * the catalogue, and three seeded rows predate that rule. They are corrected
 * here `WHERE updated_by IS NULL` — an administrator who has already made a
 * decision about orientation, religion or political views keeps it, because a
 * migration that overwrote an administrator's choice would be indistinguishable
 * from a bug. On a fresh installation the seed already writes `hidden` and this
 * statement matches nothing.
 *
 * Nothing else is seeded. There is no profile until somebody writes one, no
 * answer until somebody gives one, and no badge until an administrator grants
 * one.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import {
  BADGE_KEYS,
  BADGE_STATUSES,
  DEFAULT_PROFILE_PRIVACY,
  PROFILE_FIELD_VISIBILITIES,
  SENSITIVE_PROFILE_FIELD_KEYS,
} from '@jeiger/contracts';

/** `'public', 'matches', 'hidden'` — written from the catalogue. */
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(', ');

export class CreateProfileTables1789001100000 implements MigrationInterface {
  name = 'CreateProfileTables1789001100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    /* --------------------------------------------------- profiles, filled in */

    await queryRunner.query(`
      ALTER TABLE profiles
        ADD COLUMN display_name         text,
        ADD COLUMN bio                  text,
        ADD COLUMN home_location_id     uuid,
        ADD COLUMN language             text,
        ADD COLUMN completion_pct       integer     NOT NULL DEFAULT 0,
        ADD COLUMN privacy_json         jsonb       NOT NULL
                                        DEFAULT '${JSON.stringify(DEFAULT_PROFILE_PRIVACY)}'::jsonb,
        ADD COLUMN spotify_connected_at timestamptz
    `);

    // Property 3.
    await queryRunner.query(`
      ALTER TABLE profiles
        ADD CONSTRAINT profiles_completion_pct_check
          CHECK (completion_pct BETWEEN 0 AND 100)
    `);

    // Property 4.
    await queryRunner.query(`
      ALTER TABLE profiles
        ADD CONSTRAINT profiles_home_location_fkey FOREIGN KEY (home_location_id)
          REFERENCES locations (id) ON DELETE SET NULL
    `);

    // "Everyone whose home is here" — P21's reindex on a geo change, and the
    // partial index keeps it off the rows that named no location at all.
    await queryRunner.query(`
      CREATE INDEX profiles_home_location_idx ON profiles (home_location_id)
        WHERE home_location_id IS NOT NULL
    `);

    await queryRunner.query(
      `COMMENT ON COLUMN profiles.completion_pct IS 'PROF-4. Denormalised: recomputed on every write that could change it, read without the field set.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN profiles.privacy_json IS 'PROF-5 privacy settings. Field-level privacy is profile_field_values.visibility, not here.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN profiles.spotify_connected_at IS 'PROF-2. When the artist list was last read. No token is stored beside it, deliberately.'`,
    );

    /* ------------------------------------------------- profile_field_values */

    await queryRunner.query(`
      CREATE TABLE profile_field_values (
        user_id    uuid        NOT NULL,
        field_id   uuid        NOT NULL,
        value_json jsonb       NOT NULL,
        visibility text        NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        -- Property 1.
        CONSTRAINT profile_field_values_pkey PRIMARY KEY (user_id, field_id),
        -- Property 2.
        CONSTRAINT profile_field_values_user_fkey FOREIGN KEY (user_id)
          REFERENCES profiles (user_id) ON DELETE CASCADE,
        CONSTRAINT profile_field_values_field_fkey FOREIGN KEY (field_id)
          REFERENCES profile_fields (id) ON DELETE CASCADE,
        -- Property 5.
        CONSTRAINT profile_field_values_visibility_check
          CHECK (visibility IN (${list(PROFILE_FIELD_VISIBILITIES)}))
      )
    `);

    // "Who answered this field" — P21's indexer and P65's candidate query. The
    // other direction is the primary key's leading column and needs nothing.
    await queryRunner.query(
      `CREATE INDEX profile_field_values_field_idx ON profile_field_values (field_id)`,
    );

    await queryRunner.query(
      `COMMENT ON COLUMN profile_field_values.value_json IS 'Shaped by the field''s type. Validated by validateProfileFieldValue in @jeiger/contracts.'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN profile_field_values.visibility IS 'PROF-5 field-level privacy. Starts at the field''s visibility_default — hidden for the four sensitive fields.'`,
    );

    /* ------------------------------------------------------------ user_badges */

    await queryRunner.query(`
      CREATE TABLE user_badges (
        user_id    uuid        NOT NULL,
        badge_key  text        NOT NULL,
        status     text        NOT NULL DEFAULT 'active',
        reason     text        NOT NULL,
        granted_by uuid,
        granted_at timestamptz NOT NULL DEFAULT now(),
        revoked_by uuid,
        revoked_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_badges_pkey PRIMARY KEY (user_id, badge_key),
        CONSTRAINT user_badges_user_fkey FOREIGN KEY (user_id)
          REFERENCES profiles (user_id) ON DELETE CASCADE,
        -- Property 5, again: an uncatalogued badge cannot be granted, whatever
        -- reaches this table.
        CONSTRAINT user_badges_key_check CHECK (badge_key IN (${list(BADGE_KEYS)})),
        CONSTRAINT user_badges_status_check CHECK (status IN (${list(BADGE_STATUSES)})),
        -- Property 6.
        CONSTRAINT user_badges_revocation_check
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
      )
    `);

    // The console's "who holds this badge", and the Elite/Recognitions list.
    await queryRunner.query(
      `CREATE INDEX user_badges_key_idx ON user_badges (badge_key) WHERE status = 'active'`,
    );

    /* ------------------------------- the three sensitive fields, corrected */

    await queryRunner.query(
      `
      UPDATE profile_fields
         SET visibility_default = 'hidden',
             rec_signal = false
       WHERE key = ANY($1::text[])
         AND updated_by IS NULL
         AND (visibility_default <> 'hidden' OR rec_signal)
      `,
      [[...SENSITIVE_PROFILE_FIELD_KEYS]],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Both reference `profiles`, so they go first.
    await queryRunner.query(`DROP TABLE IF EXISTS user_badges`);
    await queryRunner.query(`DROP TABLE IF EXISTS profile_field_values`);

    await queryRunner.query(`DROP INDEX IF EXISTS profiles_home_location_idx`);
    await queryRunner.query(
      `ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_home_location_fkey`,
    );
    await queryRunner.query(
      `ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_completion_pct_check`,
    );
    await queryRunner.query(`
      ALTER TABLE profiles
        DROP COLUMN IF EXISTS spotify_connected_at,
        DROP COLUMN IF EXISTS privacy_json,
        DROP COLUMN IF EXISTS completion_pct,
        DROP COLUMN IF EXISTS language,
        DROP COLUMN IF EXISTS home_location_id,
        DROP COLUMN IF EXISTS bio,
        DROP COLUMN IF EXISTS display_name
    `);

    // The visibility correction is deliberately *not* reversed. It restored
    // three rows to what the catalogue says they must be; putting orientation,
    // religion and political views back to `public` would be a migration
    // publishing sensitive answers on the way down.
  }
}
