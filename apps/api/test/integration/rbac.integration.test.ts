/**
 * The RBAC and eligibility schema against a real PostgreSQL (`CFG-2`,
 * `AUTH-7`).
 *
 * Everything here needs a database and cannot be established any other way:
 *
 *  - the migration applies, seeds the whole catalogue and reverts cleanly;
 *  - **the seeded matrix agrees with the catalogue**, which is the whole reason
 *    `roles` and `role_permissions` exist at all — an auditor with psql and no
 *    TypeScript has to be able to read the same answer the code gives;
 *  - `user_roles` is UNIQUE with `NULLS NOT DISTINCT`, so an internal role
 *    cannot be granted twice and half-revoked;
 *  - a grant and its `admin_audit` row commit together, and the audit row is
 *    then immutable;
 *  - `eligibility_rules` ships empty and its CHECK constraints hold for a psql
 *    session, not only for the service.
 */

import {
  MUTATING_PERMISSIONS,
  PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  ROLES,
  SUPER_ADMIN_ROLE,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreateRbacAndEligibility1789000600000 } from '../../src/migrations/1789000600000-CreateRbacAndEligibility.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { RbacScopeParentRegistry } from '../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../src/modules/config/rbac/rbac.service.js';
import { Role } from '../../src/modules/config/rbac/entities/role.entity.js';
import { UserRole } from '../../src/modules/config/rbac/entities/user-role.entity.js';
import { insertRbacDefaults } from '../../src/modules/config/rbac/seed/rbac-defaults.js';
import type { RedisKeyValue } from '../../src/infra/redis/redis.types.js';

const USER = 'c0ffee00-0000-4000-8000-000000000001';
const OTHER = 'c0ffee00-0000-4000-8000-000000000002';
const ACTOR = 'a2f1c9d4-0000-4000-8000-000000000001';
const BUSINESS = 'b0000000-0000-4000-8000-00000000000d';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

/** An in-memory stand-in for Redis: the cache is not what this file is testing. */
class MemoryCache implements RedisKeyValue {
  readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<'OK'> {
    this.store.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }
}

/** `SELECT count(*)` as a number, without the index-access dance at each call. */
async function countOf(
  dataSource: DataSource,
  sql: string,
  parameters: unknown[] = [],
): Promise<number> {
  const rows: { count: string }[] = await dataSource.query(sql, parameters);
  return Number(rows[0]?.count ?? '-1');
}

/** The single row a `SELECT id …` is expected to return. */
async function idOf(dataSource: DataSource, sql: string): Promise<string> {
  const rows: { id: string }[] = await dataSource.query(sql);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`expected one row from: ${sql}`);
  return id;
}

async function tableNames(dataSource: DataSource): Promise<string[]> {
  const rows: { table_name: string }[] = await dataSource.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return rows.map((row) => row.table_name);
}

describe('roles, permissions and eligibility rules', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    // From the migrated schema each time. `user_sessions` has to exist because
    // this migration adds a column to it, which is itself worth exercising.
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreateRbacAndEligibility1789000600000().up(runner);
    } finally {
      await runner.release();
    }
  });

  describe('migration', () => {
    it('creates the five tables and the impersonation column', async () => {
      const tables = await tableNames(dataSource);
      expect(tables).toEqual(
        expect.arrayContaining([
          'roles',
          'permissions',
          'role_permissions',
          'user_roles',
          'eligibility_rules',
        ]),
      );

      const columns: { column_name: string }[] = await dataSource.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'user_sessions' AND column_name = 'impersonated_by'",
      );
      expect(columns).toHaveLength(1);
    });

    it('ships `eligibility_rules` empty, so it changes no behaviour', async () => {
      // With no rows the engine answers eligible. An availability *restriction*
      // table that switched the product off on the day it was created would be
      // the opposite of what the word means.
      expect(
        await countOf(dataSource, 'SELECT count(*)::text AS count FROM eligibility_rules'),
      ).toBe(0);
    });

    it('reverts cleanly, taking the column with it', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CreateRbacAndEligibility1789000600000().down(runner);
      } finally {
        await runner.release();
      }

      const tables = await tableNames(dataSource);
      for (const table of ['roles', 'permissions', 'role_permissions', 'user_roles']) {
        expect(tables).not.toContain(table);
      }

      const columns: { column_name: string }[] = await dataSource.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'user_sessions' AND column_name = 'impersonated_by'",
      );
      expect(columns).toHaveLength(0);
    });
  });

  describe('the seeded matrix', () => {
    it('holds every catalogued role and permission', async () => {
      expect(await countOf(dataSource, 'SELECT count(*)::text AS count FROM roles')).toBe(
        ROLES.length,
      );
      expect(await countOf(dataSource, 'SELECT count(*)::text AS count FROM permissions')).toBe(
        PERMISSIONS.length,
      );
    });

    it('agrees with the catalogue cell for cell', async () => {
      // The whole reason these tables exist: an auditor with psql and no
      // TypeScript must get the same answer the code gives.
      const rows: { role: string; permission: string }[] = await dataSource.query(
        `SELECT r.key AS role, rp.permission_key AS permission
           FROM role_permissions rp JOIN roles r ON r.id = rp.role_id`,
      );

      const stored = new Set(rows.map((row) => `${row.role}:${row.permission}`));
      const catalogued = new Set(
        ROLES.flatMap((role) => role.permissions.map((key) => `${role.key}:${key}`)),
      );
      expect(stored).toEqual(catalogued);
    });

    it('answers the auditor’s question in SQL', async () => {
      // "Which permissions let somebody change something" — the reason
      // `mutating` is a column rather than a fact only a TypeScript file knows.
      const rows: { key: string }[] = await dataSource.query(
        'SELECT key FROM permissions WHERE mutating ORDER BY key',
      );
      expect(rows.map((row) => row.key)).toEqual([...MUTATING_PERMISSIONS].toSorted());
    });

    it('gives the Read-only Auditor nothing that mutates, in the database too', async () => {
      const rows: { permission: string }[] = await dataSource.query(
        `SELECT rp.permission_key AS permission
           FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id
           JOIN permissions p ON p.key = rp.permission_key
          WHERE r.key = 'readonly_auditor' AND p.mutating`,
      );
      expect(rows).toEqual([]);

      const held: { permission: string }[] = await dataSource.query(
        `SELECT rp.permission_key AS permission
           FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
          WHERE r.key = 'readonly_auditor'`,
      );
      for (const row of held) expect(READ_ONLY_PERMISSIONS).toContain(row.permission);
    });

    it('is idempotent, and re-applying it restates rather than duplicating', async () => {
      await insertRbacDefaults(dataSource.manager);
      await insertRbacDefaults(dataSource.manager);

      expect(await countOf(dataSource, 'SELECT count(*)::text AS count FROM roles')).toBe(
        ROLES.length,
      );
    });

    it('refuses a permission key that is not `permission.<domain>.<verb>`', async () => {
      // The CHECK constraint, which holds for a psql session as well as for the
      // seeder.
      await expect(
        dataSource.query(
          "INSERT INTO permissions (key, label, mutating) VALUES ('do_anything', 'x', true)",
        ),
      ).rejects.toThrow();
    });

    it('refuses a role scope outside the four', async () => {
      await expect(
        dataSource.query("INSERT INTO roles (scope, key, label) VALUES ('galactic', 'x', 'X')"),
      ).rejects.toThrow();
    });
  });

  describe('user_roles', () => {
    it('refuses the same internal role twice, NULL scope and all', async () => {
      // `NULLS NOT DISTINCT`. Without it two NULL `scope_id`s are different
      // values, so a role could be granted twice and a revocation would remove
      // one row and leave the other.
      const roleId = await idOf(
        dataSource,
        `SELECT id FROM roles WHERE key = '${SUPER_ADMIN_ROLE}'`,
      );

      await dataSource.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
        USER,
        roleId,
      ]);
      await expect(
        dataSource.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
          USER,
          roleId,
        ]),
      ).rejects.toThrow();
    });

    it('allows one business role on two businesses', async () => {
      const roleId = await idOf(dataSource, "SELECT id FROM roles WHERE key = 'business.owner'");

      await dataSource.query(
        'INSERT INTO user_roles (user_id, role_id, scope_id) VALUES ($1, $2, $3), ($1, $2, $4)',
        [USER, roleId, BUSINESS, 'b0000000-0000-4000-8000-00000000000e'],
      );

      expect(
        await countOf(
          dataSource,
          'SELECT count(*)::text AS count FROM user_roles WHERE user_id = $1',
          [USER],
        ),
      ).toBe(2);
    });

    it('takes a grant with a role that is then dropped from the catalogue', async () => {
      // `ON DELETE CASCADE`: a role removed from a later catalogue cannot leave
      // a grant pointing at nothing.
      const roleId = await idOf(dataSource, "SELECT id FROM roles WHERE key = 'group.event_host'");
      await dataSource.query(
        'INSERT INTO user_roles (user_id, role_id, scope_id) VALUES ($1, $2, $3)',
        [USER, roleId, BUSINESS],
      );

      await dataSource.query('DELETE FROM roles WHERE id = $1', [roleId]);
      expect(
        await countOf(
          dataSource,
          'SELECT count(*)::text AS count FROM user_roles WHERE user_id = $1',
          [USER],
        ),
      ).toBe(0);
    });
  });

  describe('RbacService against real rows', () => {
    const build = () =>
      new RbacService(
        dataSource.getRepository(UserRole),
        dataSource.getRepository(Role),
        dataSource,
        new MemoryCache(),
        new AuditService(dataSource),
        new RbacScopeParentRegistry(),
      );

    it('grants, resolves and revokes, writing an audit row each way', async () => {
      const service = build();

      const assignment = await service.grant({ userId: USER, role: 'trust_safety' }, ACTOR);
      expect(await service.rolesOf(USER)).toEqual(['trust_safety']);
      expect(await service.can(USER, 'permission.user.ban')).toBe(true);
      expect(await service.can(USER, 'permission.config.edit')).toBe(false);

      await service.revoke(assignment.id, ACTOR);
      expect(await service.rolesOf(USER)).toEqual([]);

      const audits: { action: string; entity_id: string; actor_id: string }[] =
        await dataSource.query(
          "SELECT action, entity_id, actor_id FROM admin_audit WHERE entity_type = 'user_role' ORDER BY at",
        );
      expect(audits.map((row) => row.action)).toEqual(['role.grant', 'role.revoke']);
      expect(audits.every((row) => row.actor_id === ACTOR)).toBe(true);
    });

    it('leaves no audit row behind when the grant itself fails', async () => {
      // One transaction. The case where the change and its record disagree is
      // exactly the case anyone is auditing.
      const service = build();
      await service.grant({ userId: USER, role: 'trust_safety' }, ACTOR);

      await expect(
        service.grant({ userId: USER, role: 'trust_safety' }, ACTOR),
      ).rejects.toMatchObject({ reason: 'already_granted' });

      expect(
        await countOf(
          dataSource,
          "SELECT count(*)::text AS count FROM admin_audit WHERE entity_type = 'user_role'",
        ),
      ).toBe(1);
    });

    it('confines a scoped grant to its own business', async () => {
      const service = build();
      await service.grant(
        { userId: USER, role: 'business.manager', scopeId: BUSINESS, modules: ['inbox'] },
        ACTOR,
      );

      expect(await service.can(USER, 'permission.inbox.manage', BUSINESS)).toBe(true);
      expect(
        await service.can(USER, 'permission.inbox.manage', 'b0000000-0000-4000-8000-00000000000e'),
      ).toBe(false);
      // Narrowed by module: the Manager role carries this and the grant does not.
      expect(await service.can(USER, 'permission.business.edit', BUSINESS)).toBe(false);
    });

    it('refuses to revoke another business’s grant', async () => {
      const service = build();
      const assignment = await service.grant(
        { userId: USER, role: 'business.owner', scopeId: BUSINESS },
        ACTOR,
      );

      await expect(
        service.revoke(assignment.id, ACTOR, 'b0000000-0000-4000-8000-00000000000e'),
      ).rejects.toMatchObject({ reason: 'not_found' });
    });

    it('lists a business’s whole team', async () => {
      const service = build();
      await service.grant({ userId: USER, role: 'business.owner', scopeId: BUSINESS }, ACTOR);
      await service.grant(
        {
          userId: OTHER,
          role: 'business.analyst',
          scopeId: BUSINESS,
          jobTitle: 'Data',
          locationIds: [],
          modules: [],
        },
        ACTOR,
      );

      const team = await service.assignmentsAt(BUSINESS);
      expect(team.map((entry) => entry.role).toSorted()).toEqual([
        'business.analyst',
        'business.owner',
      ]);
      expect(team.find((entry) => entry.userId === OTHER)?.jobTitle).toBe('Data');
    });

    it('leaves the audit row immutable once written', async () => {
      // The append-only trigger from P07, exercised through a P13 row.
      const service = build();
      await service.grant({ userId: USER, role: 'analytics' }, ACTOR);

      await expect(
        dataSource.query("UPDATE admin_audit SET action = 'nothing.happened'"),
      ).rejects.toThrow(/append-only/u);
      await expect(dataSource.query('DELETE FROM admin_audit')).rejects.toThrow(/append-only/u);
    });
  });

  describe('eligibility_rules constraints', () => {
    it('refuses an effect outside allow and deny', async () => {
      await expect(
        dataSource.query(
          "INSERT INTO eligibility_rules (feature_keys, effect) VALUES ('{rps.challenge}', 'maybe')",
        ),
      ).rejects.toThrow();
    });

    it('refuses a rule that names no capability', async () => {
      await expect(
        dataSource.query(
          "INSERT INTO eligibility_rules (feature_keys, effect) VALUES ('{}', 'deny')",
        ),
      ).rejects.toThrow();
    });

    it('refuses an age floor above its ceiling', async () => {
      // A rule that can never match reads as a restriction and is not one,
      // which is worse than one that is refused.
      await expect(
        dataSource.query(
          "INSERT INTO eligibility_rules (feature_keys, effect, min_age_years, max_age_years) VALUES ('{rps.challenge}', 'deny', 30, 18)",
        ),
      ).rejects.toThrow();
    });

    it('accepts a well-formed rule', async () => {
      await dataSource.query(
        "INSERT INTO eligibility_rules (feature_keys, countries, effect, min_age_years, max_age_years, note) VALUES ('{rps.challenge}', '{DE}', 'deny', 0, 17, 'under 18')",
      );
      expect(
        await countOf(dataSource, 'SELECT count(*)::text AS count FROM eligibility_rules'),
      ).toBe(1);
    });
  });
});
