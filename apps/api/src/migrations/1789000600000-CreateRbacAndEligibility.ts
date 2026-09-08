/**
 * `roles`, `permissions`, `role_permissions`, `user_roles`,
 * `eligibility_rules`, and `user_sessions.impersonated_by` — PRD `CFG-2`,
 * `AUTH-7`, feature map §38 and §10.
 *
 * Four properties this migration establishes, each of which the application
 * leans on and none of which it could enforce on its own:
 *
 * 1. **`user_roles` is UNIQUE on `(user_id, role_id, scope_id)` with
 *    `NULLS NOT DISTINCT`.** Without the modifier PostgreSQL treats two NULL
 *    `scope_id`s as different values, so an internal role could be granted
 *    twice — and a revocation would then remove one row and leave the other,
 *    which is the worst possible failure for a permission system. `NULLS NOT
 *    DISTINCT` is PostgreSQL 15+; the local and cluster images are 16.
 *
 * 2. **`role_permissions` cascades from both sides.** A role removed from a
 *    later catalogue cannot leave a grant pointing at nothing, and neither can
 *    a permission.
 *
 * 3. **`user_roles.scope_id` has no foreign key, deliberately.** It points at
 *    `businesses`, `groups` or a network depending on the role's scope, and all
 *    three are built by later prompts. A polymorphic reference is not something
 *    a database can constrain; what constrains it is that making the grant
 *    needs a permission at that scope (see the entity).
 *
 * 4. **`user_roles.user_id` has no foreign key either**, and that one is worth
 *    being explicit about: `AUTH-6` erasure removes these rows through
 *    `RbacDataRightsContributor`, *not* through a cascade, because
 *    `ErasureService` deletes the `users` row last on purpose. A cascade would
 *    make this module's rows the one thing that survives a partial erasure.
 *
 * `eligibility_rules` ships **empty**. With no rows the engine answers
 * eligible, so this migration changes no behaviour — which is what an
 * *availability restriction* table should do on the day it is created.
 *
 * The catalogue is seeded here from the same `insertRbacDefaults` that
 * `pnpm db:seed` calls, so a freshly migrated database has all thirty roles and
 * the full matrix.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertRbacDefaults } from '../modules/config/rbac/seed/rbac-defaults.js';

export class CreateRbacAndEligibility1789000600000 implements MigrationInterface {
  name = 'CreateRbacAndEligibility1789000600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE permissions (
        key         text        NOT NULL,
        label       text        NOT NULL,
        description text,
        mutating    boolean     NOT NULL,
        scopes      text[]      NOT NULL DEFAULT '{}',
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT permissions_pkey PRIMARY KEY (key),
        CONSTRAINT permissions_key_shape CHECK (key ~ '^permission\\.[a-z_]+\\.[a-z_]+$')
      )
    `);

    // The auditor's question in SQL: "which permissions let somebody change
    // something". Cheap, and the reason `mutating` is a column rather than a
    // fact that only exists in a TypeScript catalogue nobody can run in `psql`.
    await queryRunner.query(`CREATE INDEX permissions_mutating_idx ON permissions (mutating)`);

    await queryRunner.query(`
      CREATE TABLE roles (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        scope       text        NOT NULL,
        key         text        NOT NULL,
        label       text        NOT NULL,
        description text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT roles_pkey PRIMARY KEY (id),
        CONSTRAINT roles_scope_check CHECK (scope IN ('internal', 'business', 'group', 'network'))
      )
    `);

    await queryRunner.query(`CREATE UNIQUE INDEX roles_key_key ON roles (key)`);
    await queryRunner.query(`CREATE INDEX roles_scope_idx ON roles (scope)`);

    await queryRunner.query(`
      CREATE TABLE role_permissions (
        role_id        uuid        NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
        permission_key text        NOT NULL REFERENCES permissions (key) ON DELETE CASCADE,
        created_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_key)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX role_permissions_permission_idx ON role_permissions (permission_key)`,
    );

    await queryRunner.query(`
      CREATE TABLE user_roles (
        id           uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id      uuid        NOT NULL,
        role_id      uuid        NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
        scope_id     uuid,
        job_title    text,
        location_ids uuid[]      NOT NULL DEFAULT '{}',
        modules      text[]      NOT NULL DEFAULT '{}',
        granted_by   uuid,
        granted_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_roles_pkey PRIMARY KEY (id)
      )
    `);

    // See property 1 in the header. This is the constraint that makes "granted
    // twice, revoked once" impossible.
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_roles_unique
        ON user_roles (user_id, role_id, scope_id) NULLS NOT DISTINCT
    `);
    await queryRunner.query(`CREATE INDEX user_roles_user_idx ON user_roles (user_id)`);
    await queryRunner.query(`CREATE INDEX user_roles_role_idx ON user_roles (role_id)`);
    await queryRunner.query(
      `CREATE INDEX user_roles_scope_idx ON user_roles (scope_id) WHERE scope_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE eligibility_rules (
        id             uuid        NOT NULL DEFAULT gen_random_uuid(),
        feature_keys   text[]      NOT NULL,
        countries      text[]      NOT NULL DEFAULT '{}',
        min_age_years  smallint,
        max_age_years  smallint,
        effect         text        NOT NULL,
        enabled        boolean     NOT NULL DEFAULT true,
        note           text,
        updated_by     uuid,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT eligibility_rules_pkey PRIMARY KEY (id),
        CONSTRAINT eligibility_rules_effect_check CHECK (effect IN ('allow', 'deny')),
        CONSTRAINT eligibility_rules_keys_check CHECK (cardinality(feature_keys) > 0),
        -- A floor above its ceiling is a rule that can never match, which is
        -- worse than one that is refused: it reads as a restriction and is not
        -- one. The service checks it too; this is what holds for a psql session.
        CONSTRAINT eligibility_rules_age_check CHECK (
          min_age_years IS NULL OR max_age_years IS NULL OR min_age_years <= max_age_years
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX eligibility_rules_enabled_idx ON eligibility_rules (enabled) WHERE enabled`,
    );

    // `AUTH-7`. An impersonation is a real, revocable session; this column is
    // what makes it one rather than a token nobody recorded.
    await queryRunner.query(`ALTER TABLE user_sessions ADD COLUMN impersonated_by uuid`);
    await queryRunner.query(
      `CREATE INDEX user_sessions_impersonated_idx
         ON user_sessions (impersonated_by) WHERE impersonated_by IS NOT NULL`,
    );

    await insertRbacDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE user_sessions DROP COLUMN impersonated_by`);
    await queryRunner.query(`DROP TABLE eligibility_rules`);
    await queryRunner.query(`DROP TABLE user_roles`);
    await queryRunner.query(`DROP TABLE role_permissions`);
    await queryRunner.query(`DROP TABLE roles`);
    await queryRunner.query(`DROP TABLE permissions`);
  }
}
