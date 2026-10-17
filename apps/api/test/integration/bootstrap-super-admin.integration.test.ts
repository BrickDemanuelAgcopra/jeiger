/**
 * The first production Super Admin (prod operator ruling R2, 2026-10-17;
 * ADR-048): `identity:bootstrap-super-admin`, against every migration.
 *
 * What it must do, each case below:
 *
 *  - grant `super_admin` to an existing account found by its email address,
 *    through `RbacService` (the console's service), and print only the
 *    account id and the role (the real script, imported: its top-level code is
 *    the run, as `staging-seed-script-mode` does);
 *  - write the grant's one `admin_audit` row with no person as actor and
 *    `actor: "bootstrap"` plus the note;
 *  - refuse once anybody holds a role that carries `permission.role.assign`,
 *    and refuse an address no account has, writing nothing either way;
 *  - grant exactly once when several run at the same moment;
 *  - run with `JEIGER_ENV=prod` and import nothing from the staging seed.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { EnvService } from '../../src/env/env.service.js';
import type { RedisKeyValue } from '../../src/infra/redis/redis.types.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { Role } from '../../src/modules/config/rbac/entities/role.entity.js';
import { UserRole } from '../../src/modules/config/rbac/entities/user-role.entity.js';
import { RbacScopeParentRegistry } from '../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../src/modules/config/rbac/rbac.service.js';
import { BlindIndex } from '../../src/modules/identity/crypto/blind-index.js';
import { KeyMaterial } from '../../src/modules/identity/crypto/key-material.js';
import { PiiCipher } from '../../src/modules/identity/crypto/pii-cipher.js';
import { User } from '../../src/modules/identity/entities/user.entity.js';
import { bootstrap } from '../../src/modules/identity/scripts/bootstrap-super-admin.lib.js';
import { UserStore } from '../../src/modules/identity/user-store.service.js';
import { applyFullSchema } from './support/full-schema.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const NOTE = 'first prod Super Admin, run by the owner as brick (R2)';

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

describe('identity:bootstrap-super-admin', () => {
  let dataSource: DataSource;
  let users: UserStore;
  let rbac: RbacService;
  const ids: Record<string, string> = {};

  const ports = () => ({
    accountIdByEmail: async (email: string) => (await users.findByEmail(email))?.id ?? null,
    bootstrapSuperAdmin: async (userId: string, note: string) =>
      rbac.bootstrapSuperAdmin(userId, note),
  });

  async function grantsOf(userId: string): Promise<{ role: string; granted_by: string | null }[]> {
    return dataSource.query(
      `SELECT r.key AS role, ur.granted_by FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1`,
      [userId],
    );
  }

  async function auditCount(): Promise<number> {
    const rows: { n: number }[] = await dataSource.query(
      `SELECT count(*)::int AS n FROM admin_audit WHERE action = 'role.grant'`,
    );
    return rows[0]?.n ?? -1;
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();

    const keys = new KeyMaterial({
      get: (key: string) => process.env[key],
      optional: (key: string) => process.env[key],
      isProduction: false,
    } as unknown as EnvService);
    await keys.onModuleInit();
    users = new UserStore(
      dataSource.getRepository(User),
      new PiiCipher(keys),
      new BlindIndex(keys),
    );
    rbac = new RbacService(
      dataSource.getRepository(UserRole),
      dataSource.getRepository(Role),
      dataSource,
      new MemoryCache(),
      new AuditService(dataSource),
      new RbacScopeParentRegistry(),
    );

    const names = ['owner', 'second', 'racer-1', 'racer-2', 'racer-3', 'racer-4', 'racer-5'];
    const created = await Promise.all(
      names.map(async (name) =>
        users.create({
          email: `r2-${name}@example.test`,
          displayName: name,
          country: null,
          locale: null,
          userType: 'consumer',
        }),
      ),
    );
    names.forEach((name, index) => {
      ids[name] = created[index]?.id ?? '';
    });
  }, 180_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  it('grants super_admin through the real script, audited as "bootstrap", printing only the id and the role', async () => {
    const saved = { argv: process.argv, env: process.env['JEIGER_ENV'], exit: process.exitCode };
    process.argv = [
      saved.argv[0] ?? 'node',
      'bootstrap-super-admin.js',
      '--email',
      'r2-owner@example.test',
      '--note',
      NOTE,
    ];
    process.env['JEIGER_ENV'] = 'prod';
    const log = vi.spyOn(console, 'log');
    const error = vi.spyOn(console, 'error');
    let lines: string[] = [];
    let errors: string[] = [];
    try {
      await import('../../src/modules/identity/scripts/bootstrap-super-admin.js');
    } finally {
      process.argv = saved.argv;
      if (saved.env === undefined) Reflect.deleteProperty(process.env, 'JEIGER_ENV');
      else process.env['JEIGER_ENV'] = saved.env;
      lines = log.mock.calls.map((call) => String(call[0]));
      errors = error.mock.calls.map((call) => String(call[0]));
      log.mockRestore();
      error.mockRestore();
    }
    const exitCode = process.exitCode;
    process.exitCode = saved.exit;

    expect(exitCode, errors.join('\n')).not.toBe(1);
    expect(lines).toContain(
      `identity:bootstrap-super-admin: user ${ids['owner'] ?? ''} role super_admin`,
    );
    // Nothing but that line: no address, no note, no token.
    expect(lines.filter((line) => line.startsWith('identity:'))).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('r2-owner@example.test');

    expect(await grantsOf(ids['owner'] ?? '')).toEqual([{ role: 'super_admin', granted_by: null }]);
    const audit: { actor_id: string | null; after_json: Record<string, unknown> }[] =
      await dataSource.query(
        `SELECT actor_id, after_json FROM admin_audit WHERE action = 'role.grant' ORDER BY at`,
      );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_id).toBeNull();
    expect(audit[0]?.after_json).toMatchObject({
      userId: ids['owner'],
      role: 'super_admin',
      bootstrap: { actor: 'bootstrap', note: NOTE },
    });
  }, 300_000);

  it('refuses once somebody holds a role that grants roles, writing nothing', async () => {
    const before = await auditCount();
    await expect(
      bootstrap(ports(), { email: 'r2-second@example.test', note: NOTE }),
    ).rejects.toThrow(
      'Refused: 1 grant(s) of a role carrying permission.role.assign already exist',
    );
    expect(await grantsOf(ids['second'] ?? '')).toEqual([]);
    expect(await auditCount()).toBe(before);
  });

  it('refuses an address no account has, and an empty note', async () => {
    const before = await auditCount();
    await expect(bootstrap(ports(), { email: 'nobody@example.test', note: NOTE })).rejects.toThrow(
      'No account has that email address',
    );
    await expect(rbac.bootstrapSuperAdmin(ids['second'] ?? '', '   ')).rejects.toThrow(
      'A bootstrap needs a note',
    );
    expect(await auditCount()).toBe(before);
  });

  it('grants exactly once when five run at the same moment on an empty database', async () => {
    await dataSource.query(`DELETE FROM user_roles`);
    const racers = ['racer-1', 'racer-2', 'racer-3', 'racer-4', 'racer-5'];
    const results = await Promise.allSettled(
      racers.map(async (name) => rbac.bootstrapSuperAdmin(ids[name] ?? '', NOTE)),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rows: { n: number }[] = await dataSource.query(
      `SELECT count(*)::int AS n FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE r.key = 'super_admin'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('waits on the bootstrap lock, so a grant committed meanwhile refuses it (the lock, not luck)', async () => {
    await dataSource.query(`DELETE FROM user_roles`);
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    let settled = false;
    let outcome: Promise<unknown> = Promise.resolve();
    try {
      // What a concurrent bootstrap holds between its check and its insert.
      await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'rbac.bootstrap-super-admin',
      ]);
      await holder.query(
        `INSERT INTO user_roles (user_id, role_id, granted_at)
         SELECT $1, id, now() FROM roles WHERE key = 'super_admin'`,
        [ids['racer-1']],
      );

      outcome = rbac.bootstrapSuperAdmin(ids['racer-2'] ?? '', NOTE).finally(() => {
        settled = true;
      });
      outcome.catch(() => undefined);
      await new Promise((done) => setTimeout(done, 750));
      // Without the lock it would have counted nobody and granted already.
      expect(settled).toBe(false);
      await holder.commitTransaction();
    } finally {
      if (holder.isTransactionActive) await holder.rollbackTransaction();
      await holder.release();
    }
    await expect(outcome).rejects.toThrow('Refused: 1 grant(s)');
    expect(await grantsOf(ids['racer-2'] ?? '')).toEqual([]);
  });

  it('imports nothing from the staging seed', () => {
    for (const file of ['bootstrap-super-admin.ts', 'bootstrap-super-admin.lib.ts']) {
      const text = readFileSync(
        resolve(import.meta.dirname, '../../src/modules/identity/scripts', file),
        'utf8',
      );
      expect(text, file).not.toMatch(/staging-seed/u);
    }
  });
});
