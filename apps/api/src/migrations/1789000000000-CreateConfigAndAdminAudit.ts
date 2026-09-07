/**
 * `config` and `admin_audit` — PDD §5.2, PRD `CFG-1` / `CFG-2`.
 *
 * The first migration in the repository, and the one that establishes two
 * properties the rest of the platform leans on:
 *
 * 1. **`config` is keyed by (key, scope).** PDD §5.2 lists no surrogate id, and
 *    the pair is the identity of a row. As a primary key it makes "two rows
 *    fighting over one setting" impossible and lets `ConfigStore.set` upsert in
 *    one statement rather than read-then-write.
 *
 * 2. **`admin_audit` is append-only, enforced by the database.** Three triggers
 *    cover `UPDATE`, `DELETE` and `TRUNCATE`. The third is not decoration: a
 *    row-level trigger does not fire on `TRUNCATE`, so without a statement-level
 *    one a single `TRUNCATE admin_audit` would erase the entire log while every
 *    other guard reported success. PRD §8 (Auditability) and CLAUDE.md ("never
 *    mutate audit/ledger/game-log rows") ask for exactly this, and an
 *    application-side rule would only bind the code that remembers it.
 *
 * The defaults are seeded here, from the same `insertConfigDefaults` that
 * `pnpm db:seed` calls, with `ON CONFLICT DO NOTHING` — so a redeploy never
 * reverts an administrator's value.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertConfigDefaults } from '../modules/config/seed/config-defaults.js';

export class CreateConfigAndAdminAudit1789000000000 implements MigrationInterface {
  name = 'CreateConfigAndAdminAudit1789000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE config (
        key         text        NOT NULL,
        scope       text        NOT NULL,
        value_json  jsonb       NOT NULL,
        updated_by  uuid,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT config_pkey PRIMARY KEY (key, scope)
      )
    `);

    // Every resolution reads one key across up to four scopes, so the primary
    // key's leading column is already the right index. This one serves the
    // admin console's other question — "what has been overridden for this
    // tenant/region" — which the primary key cannot answer.
    await queryRunner.query(`CREATE INDEX config_scope_idx ON config (scope)`);

    await queryRunner.query(`
      CREATE TABLE admin_audit (
        id           uuid        NOT NULL DEFAULT gen_random_uuid(),
        actor_id     uuid,
        action       text        NOT NULL,
        entity_type  text        NOT NULL,
        entity_id    text        NOT NULL,
        before_json  jsonb,
        after_json   jsonb,
        at           timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT admin_audit_pkey PRIMARY KEY (id)
      )
    `);

    await queryRunner.query(
      `CREATE INDEX admin_audit_entity_idx ON admin_audit (entity_type, entity_id, at)`,
    );
    await queryRunner.query(`CREATE INDEX admin_audit_actor_idx ON admin_audit (actor_id, at)`);

    await queryRunner.query(`
      CREATE FUNCTION admin_audit_append_only() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'admin_audit is append-only; % is not permitted', TG_OP
          USING ERRCODE = '0A000';
      END;
      $$
    `);

    await queryRunner.query(`
      CREATE TRIGGER admin_audit_no_mutation
        BEFORE UPDATE OR DELETE ON admin_audit
        FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only()
    `);

    // Statement-level, because TRUNCATE never fires a row-level trigger — and
    // TRUNCATE is the one statement that could empty the log in a single line.
    await queryRunner.query(`
      CREATE TRIGGER admin_audit_no_truncate
        BEFORE TRUNCATE ON admin_audit
        FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_append_only()
    `);

    await insertConfigDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Triggers go with the table; the function is the only object that would
    // survive a `DROP TABLE` and has to be named explicitly.
    await queryRunner.query(`DROP TABLE admin_audit`);
    await queryRunner.query(`DROP FUNCTION admin_audit_append_only()`);
    await queryRunner.query(`DROP TABLE config`);
  }
}
