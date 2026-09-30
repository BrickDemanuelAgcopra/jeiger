/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Pro Networks against PostgreSQL (P100a · `NET-1`; ADR-135): the migration's
 * CHECKs and its two partial unique indexes, `NetworkStore`'s SQL (the
 * conditional moves, the keyset list, the parent query, erasure), and the
 * whole reach — a real `network.admin` grant through the real `RbacService`
 * reaching a group only while the network is approved and the group active.
 *
 * Every migration is applied (the P89 rule), so a later migration that
 * touches either table is exercised here too.
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { RedisKeyValue } from '../../src/infra/redis/redis.types.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { Role } from '../../src/modules/config/rbac/entities/role.entity.js';
import { UserRole } from '../../src/modules/config/rbac/entities/user-role.entity.js';
import { RbacScopeParentRegistry } from '../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../src/modules/config/rbac/rbac.service.js';
import { NetworkScopeParents } from '../../src/modules/group/networks/network-contributors.js';
import { NetworkStore } from '../../src/modules/group/networks/network.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const ADMIN = '99999999-4444-4000-8000-000000000001';
const STAFF = '99999999-4444-4000-8000-000000000002';
const GROUP = '99999999-4444-4000-8000-0000000000a1';
const OTHER_GROUP = '99999999-4444-4000-8000-0000000000a2';
const NOW = new Date('2026-09-30T12:00:00Z');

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

async function allMigrations(): Promise<MigrationInterface[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d+-.+\.ts$/u.test(name))
    .toSorted();
  const migrations: MigrationInterface[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(MIGRATIONS_DIR, file)).href)) as Record<
      string,
      unknown
    >;
    for (const exported of Object.values(module)) {
      if (typeof exported === 'function' && /\d{13}$/u.test(exported.name)) {
        migrations.push(new (exported as new () => MigrationInterface)());
      }
    }
  }
  return migrations;
}

let dataSource: DataSource;
let store: NetworkStore;

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
  const runner = dataSource.createQueryRunner();
  try {
    for (const migration of await allMigrations()) await migration.up(runner);
  } finally {
    await runner.release();
  }
  store = new NetworkStore(dataSource);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query('TRUNCATE network_groups, networks, user_roles CASCADE');
});

async function network(slug: string, status = 'approved'): Promise<string> {
  const row = await dataSource.transaction(async (manager) =>
    store.insert(
      {
        slug,
        name: slug,
        description: null,
        websiteUrl: null,
        socialLinks: [{ label: 'Site', url: 'https://example.test/' }],
        ownerUserId: ADMIN,
        createdBy: ADMIN,
      },
      manager,
    ),
  );
  if (status !== 'pending') {
    await dataSource.query(
      `UPDATE networks SET status = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
      [row.id, status, STAFF],
    );
  }
  return row.id;
}

async function enrol(networkId: string, groupId: string, status: 'invited' | 'active' = 'active') {
  return dataSource.transaction(async (manager) => {
    const invited = await store.insertMembership(
      { networkId, groupId, invitedBy: ADMIN, invitedAt: NOW },
      manager,
    );
    if (status === 'invited') return invited;
    const moved = await store.moveMembership(invited.id, 'invited', 'active', ADMIN, NOW, manager);
    if (moved === undefined) throw new Error('did not move');
    return moved;
  });
}

function codeOf(error: unknown): string | undefined {
  return error instanceof QueryFailedError
    ? (error.driverError as { code?: string }).code
    : undefined;
}

describe('the schema', () => {
  it('refuses a status outside the catalogue, and a decided status with no instant', async () => {
    const id = await network('hikers', 'pending');
    await expect(
      dataSource.query(`UPDATE networks SET status = 'paused' WHERE id = $1`, [id]),
    ).rejects.toSatisfy((error) => codeOf(error) === '23514');
    await expect(
      dataSource.query(`UPDATE networks SET status = 'approved' WHERE id = $1`, [id]),
    ).rejects.toSatisfy((error) => codeOf(error) === '23514');
  });

  it('keeps a slug taken, even after a close', async () => {
    const id = await network('hikers');
    await dataSource.query(`UPDATE networks SET status = 'closed' WHERE id = $1`, [id]);
    await expect(network('hikers')).rejects.toSatisfy((error) => codeOf(error) === '23505');
  });

  it('holds a group in one network at a time (q906)', async () => {
    const first = await network('first');
    const second = await network('second');
    await enrol(first, GROUP);
    const invitation = await enrol(second, GROUP, 'invited');
    await expect(
      dataSource.transaction(async (manager) =>
        store.moveMembership(invitation.id, 'invited', 'active', ADMIN, NOW, manager),
      ),
    ).rejects.toSatisfy((error) => codeOf(error) === '23505');
  });

  it('allows one live row per network and group, and a fresh invitation after a decline', async () => {
    const id = await network('hikers');
    const invitation = await enrol(id, GROUP, 'invited');
    await expect(enrol(id, GROUP, 'invited')).rejects.toSatisfy(
      (error) => codeOf(error) === '23505',
    );
    await dataSource.transaction(async (manager) =>
      store.moveMembership(invitation.id, 'invited', 'declined', ADMIN, NOW, manager),
    );
    await expect(enrol(id, GROUP, 'invited')).resolves.toMatchObject({ status: 'invited' });
  });

  it('stamps the instants the CHECKs demand, and refuses a live row with an end', async () => {
    const id = await network('hikers');
    const active = await enrol(id, GROUP);
    expect(active.joinedAt?.toISOString()).toBe(NOW.toISOString());
    expect(active.endedAt).toBeNull();
    await expect(
      dataSource.query(`UPDATE network_groups SET ended_at = now() WHERE id = $1`, [active.id]),
    ).rejects.toSatisfy((error) => codeOf(error) === '23514');
  });

  it('lets media name a network as its owner', async () => {
    const [row] = (await dataSource.query(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'media_owner_type_check'`,
    )) as { definition: string }[];
    expect(row?.definition).toContain(`'network'::text`);
  });
});

describe('NetworkStore', () => {
  it('moves a row only from the status it expects', async () => {
    const id = await network('hikers');
    const active = await enrol(id, GROUP);
    const again = await dataSource.transaction(async (manager) =>
      store.moveMembership(active.id, 'invited', 'active', ADMIN, NOW, manager),
    );
    expect(again).toBeUndefined();
    const left = await dataSource.transaction(async (manager) =>
      store.moveMembership(active.id, 'active', 'left', ADMIN, NOW, manager),
    );
    expect(left).toMatchObject({ status: 'left', endedAt: NOW });
  });

  it('ends every live row of a network, and counts only the moved ones', async () => {
    const id = await network('hikers');
    await enrol(id, GROUP);
    await enrol(id, OTHER_GROUP, 'invited');
    const ended = await dataSource.transaction(async (manager) =>
      store.endLiveMemberships(id, ADMIN, NOW, manager),
    );
    expect(ended).toBe(2);
    expect(await store.membershipsOf(id, ['invited', 'active'])).toEqual([]);
  });

  it('pages the admin list newest first on its keyset, and filters by status', async () => {
    const ids: string[] = [];
    for (const slug of ['a-net', 'b-net', 'c-net']) ids.push(await network(slug));
    await dataSource.query(`UPDATE networks SET created_at = $2 WHERE id = $1`, [
      ids[0],
      new Date('2026-01-01T00:00:00Z'),
    ]);
    const first = await store.list(undefined, null, 2);
    expect(first.rows).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const [instant, lastId] = (first.nextCursor ?? '').split('|');
    const second = await store.list(
      undefined,
      { createdAt: new Date(instant ?? ''), id: lastId ?? '' },
      2,
    );
    expect(second.rows.map((row) => row.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
    expect((await store.list('pending', null, 10)).rows).toEqual([]);
  });

  it('counts active groups per network', async () => {
    const id = await network('hikers');
    await enrol(id, GROUP);
    await enrol(id, OTHER_GROUP, 'invited');
    expect(await store.activeGroupCounts([id, randomUUID()])).toEqual(new Map([[id, 1]]));
  });

  it('forgets an account in both tables and keeps the rows', async () => {
    const id = await network('hikers');
    await enrol(id, GROUP);
    await dataSource.transaction(async (manager) => store.forget(ADMIN, manager));
    const [row] = (await dataSource.query(
      `SELECT owner_user_id, created_by FROM networks WHERE id = $1`,
      [id],
    )) as { owner_user_id: string | null; created_by: string | null }[];
    expect(row).toEqual({ owner_user_id: null, created_by: null });
    const [membership] = (await dataSource.query(
      `SELECT invited_by, decided_by FROM network_groups WHERE network_id = $1`,
      [id],
    )) as { invited_by: string | null; decided_by: string | null }[];
    expect(membership).toEqual({ invited_by: null, decided_by: null });
    expect(await store.foundedBy(ADMIN)).toEqual([]);
  });
});

describe('a real network.admin grant reaching a real group (ADR-135)', () => {
  function rbac(): RbacService {
    const parents = new RbacScopeParentRegistry();
    new NetworkScopeParents(parents, store).onModuleInit();
    return new RbacService(
      dataSource.getRepository(UserRole),
      dataSource.getRepository(Role),
      dataSource,
      new MemoryCache(),
      new AuditService(dataSource),
      parents,
    );
  }

  it('reaches only an active group of an approved network', async () => {
    const service = rbac();
    const id = await network('hikers');
    await service.grant({ userId: ADMIN, role: 'network.admin', scopeId: id }, STAFF);
    const edit = async (groupId: string) => service.can(ADMIN, 'permission.group.edit', groupId);

    expect(await edit(GROUP)).toBe(false);
    await enrol(id, GROUP);
    await enrol(id, OTHER_GROUP, 'invited');
    expect(await edit(GROUP)).toBe(true);
    expect(await edit(OTHER_GROUP)).toBe(false);
    expect(await service.can(ADMIN, 'permission.group.transfer', GROUP)).toBe(false);

    await dataSource.query(`UPDATE networks SET status = 'suspended' WHERE id = $1`, [id]);
    expect(await edit(GROUP)).toBe(false);
    await dataSource.query(`UPDATE networks SET status = 'approved' WHERE id = $1`, [id]);
    expect(await edit(GROUP)).toBe(true);

    await dataSource.query(
      `UPDATE network_groups SET status = 'left', ended_at = now() WHERE group_id = $1`,
      [GROUP],
    );
    expect(await edit(GROUP)).toBe(false);
    // A subject that is not a uuid is no group: no parents, and no cast error.
    expect(await store.reachingNetworksOf('not-a-uuid')).toEqual([]);
  });

  it('seeded `permission.enterprise.read` into the matrix, held by the Enterprise Account Manager', async () => {
    const rows = (await dataSource.query(
      `SELECT r.key FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
        WHERE rp.permission_key = 'permission.enterprise.read'
        ORDER BY r.key`,
    )) as { key: string }[];
    expect(rows.map((row) => row.key)).toEqual(
      expect.arrayContaining(['enterprise_account_manager']),
    );
  });
});
