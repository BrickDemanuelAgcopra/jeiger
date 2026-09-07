/**
 * `feature_flags` and the `experiments` stub — PDD §5.2, PRD `FLAG-1`.
 *
 * Two tables, and only one of them is implemented.
 *
 * **`feature_flags`** is keyed by the flag key. PDD §5.2 lists no surrogate id,
 * and unlike `config` there is no scope column: a flag is one switch whose
 * audience lives inside `targeting_json`. Two CHECK constraints carry rules that
 * would otherwise exist only in TypeScript — the four states and the 0–100
 * percentage. They are cheap and they hold for anything that can reach the
 * table, including a `psql` session and a restored dump, which is the same
 * argument the `admin_audit` triggers make one migration earlier.
 *
 * All twenty catalogued flags are seeded **disabled**, from the same
 * `insertFlagDefaults` that `pnpm db:seed` calls, with `ON CONFLICT DO NOTHING`
 * — so a redeploy never switches off a feature the business has released.
 *
 * **`experiments` is deliberately a stub for P105.** P08's prompt asks to leave
 * one, and the honest way to do that is to create the identity of the thing and
 * refuse to guess the rest: a key, the flag it is scoped to, a state, and one
 * opaque `definition_json`. P105 owns variants, cohorts, exposure logging and
 * the results read model, and it will alter this table when it knows their
 * shape. There is no entity and no service — an entity nothing reads is dead
 * code that later has to be distinguished from live code.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertFlagDefaults } from '../modules/flags/seed/flag-defaults.js';

export class CreateFeatureFlagsAndExperiments1789000100000 implements MigrationInterface {
  name = 'CreateFeatureFlagsAndExperiments1789000100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE feature_flags (
        key            text        NOT NULL,
        state          text        NOT NULL,
        rollout_pct    smallint    NOT NULL DEFAULT 0,
        targeting_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_by     uuid,
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT feature_flags_pkey PRIMARY KEY (key),
        CONSTRAINT feature_flags_state_check
          CHECK (state IN ('enabled', 'disabled', 'beta', 'rollout')),
        CONSTRAINT feature_flags_rollout_pct_check
          CHECK (rollout_pct BETWEEN 0 AND 100)
      )
    `);

    // No secondary index. The table is the size of the catalogue — twenty rows
    // — and every access is either the primary key or a full scan for the admin
    // list; an index on `state` would be read past by the planner and would
    // still have to be maintained on every rollout step.

    await queryRunner.query(`
      CREATE TABLE experiments (
        key             text        NOT NULL,
        flag_key        text,
        state           text        NOT NULL DEFAULT 'draft',
        definition_json jsonb       NOT NULL DEFAULT '{}'::jsonb,
        updated_by      uuid,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT experiments_pkey PRIMARY KEY (key),
        -- An experiment is scoped to the flag that admits its cohort, so
        -- deleting that flag must not leave the experiment pointing at nothing.
        -- ON DELETE SET NULL rather than CASCADE: losing the experiment's
        -- results because someone tidied a flag would be the worse outcome.
        CONSTRAINT experiments_flag_key_fkey FOREIGN KEY (flag_key)
          REFERENCES feature_flags (key) ON DELETE SET NULL
      )
    `);

    // Said in the database as well as here, because the next person to meet
    // this table will meet it in `psql` or a schema diff, not in this file.
    await queryRunner.query(
      `COMMENT ON TABLE experiments IS 'Stub for P105 (FLAG-1 experiments). definition_json is deliberately opaque: variants, cohorts and exposure logging are P105''s to shape.'`,
    );

    await insertFlagDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // `experiments` first: it holds the foreign key.
    await queryRunner.query(`DROP TABLE experiments`);
    await queryRunner.query(`DROP TABLE feature_flags`);
  }
}
