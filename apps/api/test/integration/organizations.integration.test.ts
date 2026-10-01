/* oxlint-disable no-await-in-loop -- migrations run in order. */
/**
 * Enterprise organizations against PostgreSQL (P101a · `ADS-3`; ADR-141): the
 * migration's CHECKs and partial unique indexes, `OrganizationStore`'s SQL (the
 * parent query, the import engine's lookup, the conditional moves, the import's
 * applied CHECK, erasure), and the whole reach — a real business-ladder grant
 * at a location group through the real `RbacService`.
 *
 * Every migration is applied (the P89 rule).
 */

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DataSource, QueryFailedError, type MigrationInterface } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import type { RedisKeyValue } from '../../src/infra/redis/redis.types.js';
import { OrganizationScopeParents } from '../../src/modules/business/organizations/organization-contributors.js';
import { OrganizationStore } from '../../src/modules/business/organizations/organization.store.js';
import { LeadRoutingStore } from '../../src/modules/business/organizations/routing/lead-routing.store.js';
import { AuditService } from '../../src/modules/config/audit.service.js';
import { Role } from '../../src/modules/config/rbac/entities/role.entity.js';
import { UserRole } from '../../src/modules/config/rbac/entities/user-role.entity.js';
import { RbacScopeParentRegistry } from '../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../src/modules/config/rbac/rbac.service.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const MIGRATIONS_DIR = join(import.meta.dirname, '../../src/migrations');
const FOUNDER = '99999999-5555-4000-8000-000000000001';
const REGIONAL = '99999999-5555-4000-8000-000000000002';
const SHOP_A = '99999999-5555-4000-8000-0000000000a1';
const SHOP_B = '99999999-5555-4000-8000-0000000000a2';
const LONE_BEFORE = '99999999-5555-4000-8000-0000000000a8';
const LONE_AFTER = '99999999-5555-4000-8000-0000000000a9';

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
let store: OrganizationStore;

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
  store = new OrganizationStore(dataSource);
}, 180_000);

afterAll(async () => {
  await dataSource?.destroy();
});

beforeEach(async () => {
  await dataSource.query(
    `TRUNCATE organization_imports, organization_location_group_members,
              organization_location_groups, organization_locations,
              business_organizations, user_roles CASCADE`,
  );
});

async function organization(status = 'active'): Promise<string> {
  const row = await dataSource.transaction(async (manager) =>
    store.insert(
      { name: 'Brand', description: null, ownerUserId: FOUNDER, createdBy: FOUNDER },
      manager,
    ),
  );
  if (status !== 'active') {
    await dataSource.query(
      `UPDATE business_organizations SET status = $2, decided_at = now() WHERE id = $1`,
      [row.id, status],
    );
  }
  return row.id;
}

async function locate(organizationId: string, businessId: string, storeCode: string | null = null) {
  return dataSource.transaction(async (manager) =>
    store.insertLocation({ organizationId, businessId, storeCode, addedBy: FOUNDER }, manager),
  );
}

async function group(organizationId: string, businessIds: readonly string[]): Promise<string> {
  return dataSource.transaction(async (manager) => {
    const row = await store.insertGroup(organizationId, 'East', manager);
    await store.replaceGroupMembers(row.id, businessIds, manager);
    return row.id;
  });
}

function violation(error: unknown): string | undefined {
  return error instanceof QueryFailedError
    ? (error.driverError as { constraint?: string }).constraint
    : undefined;
}

describe('organization schema', () => {
  it('holds a listing to one active organization, history aside', async () => {
    const first = await organization();
    const second = await organization();
    const location = await locate(first, SHOP_A);
    const refused = await locate(second, SHOP_A).catch((error: unknown) => error);
    expect(violation(refused)).toBe('organization_locations_one_active_idx');

    await dataSource.transaction(async (manager) =>
      store.endLocation(location.id, 'left', manager),
    );
    await expect(locate(second, SHOP_A)).resolves.toEqual(
      expect.objectContaining({ status: 'active' }),
    );
  });

  it('holds a store code to one active location, case-blind', async () => {
    const id = await organization();
    await locate(id, SHOP_A, 'NYC-01');
    const refused = await locate(id, SHOP_B, 'nyc-01').catch((error: unknown) => error);
    expect(violation(refused)).toBe('organization_locations_store_code_idx');
    await dataSource.transaction(async (manager) =>
      expect(store.storeCodeTaken(id, 'Nyc-01', null, manager)).resolves.toBe(true),
    );
  });

  it('refuses a suspension with no instant, and an applied import without results', async () => {
    const id = await organization();
    await expect(
      dataSource.query(`UPDATE business_organizations SET status = 'suspended' WHERE id = $1`, [
        id,
      ]),
    ).rejects.toSatisfy(
      (error: unknown) => violation(error) === 'business_organizations_decided_check',
    );

    const record = await store.insertImport({
      organizationId: id,
      rows: [],
      problems: [],
      createdBy: FOUNDER,
    });
    await expect(
      dataSource.query(`UPDATE organization_imports SET status = 'applied' WHERE id = $1`, [
        record.id,
      ]),
    ).rejects.toSatisfy(
      (error: unknown) => violation(error) === 'organization_imports_applied_check',
    );
  });
});

describe('OrganizationStore SQL', () => {
  it('names the organization and the groups above an active location of an active organization', async () => {
    const id = await organization();
    const location = await locate(id, SHOP_A);
    await locate(id, SHOP_B);
    const east = await group(id, [SHOP_A]);

    expect((await store.reachingParentsOf(SHOP_A)).toSorted()).toEqual([id, east].toSorted());
    expect(await store.reachingParentsOf(SHOP_B)).toEqual([id]);

    await dataSource.query(
      `UPDATE business_organizations SET status = 'suspended', decided_at = now() WHERE id = $1`,
      [id],
    );
    expect(await store.reachingParentsOf(SHOP_A)).toEqual([]);
    await dataSource.query(`UPDATE business_organizations SET status = 'active' WHERE id = $1`, [
      id,
    ]);

    // A stale membership row of a location that ended reaches nothing.
    await dataSource.transaction(async (manager) =>
      store.endLocation(location.id, 'removed', manager),
    );
    expect(await store.reachingParentsOf(SHOP_A)).toEqual([]);
    expect((await store.activeMembersOfGroups([east])).get(east)).toEqual([]);
  });

  it('resolves store codes case-blind and business ids, active locations only', async () => {
    const id = await organization();
    await locate(id, SHOP_A, 'NYC-01');
    const ended = await locate(id, SHOP_B, 'NYC-02');
    await dataSource.transaction(async (manager) => store.endLocation(ended.id, 'left', manager));

    const resolved = await store.resolveLocations(id, [
      'nyc-01',
      SHOP_A.toUpperCase(),
      'NYC-02',
      SHOP_B,
    ]);
    expect([...resolved.entries()]).toEqual([
      ['nyc-01', { businessId: SHOP_A, storeCode: 'NYC-01' }],
      [SHOP_A.toUpperCase(), { businessId: SHOP_A, storeCode: 'NYC-01' }],
    ]);
  });

  it('moves an import once, either way', async () => {
    const id = await organization();
    const record = await store.insertImport({
      organizationId: id,
      rows: [],
      problems: [],
      createdBy: FOUNDER,
    });
    await dataSource.transaction(async (manager) => {
      await store.lockImport(record.id, manager);
      await store.markImportApplied(record.id, [], FOUNDER, manager);
    });
    expect((await store.importById(record.id))?.status).toBe('applied');
    await dataSource.transaction(async (manager) =>
      expect(store.markImportDiscarded(record.id, manager)).resolves.toBe(false),
    );
  });

  it('drops a leaving location from its groups, and finds organizations behind grant scopes', async () => {
    const id = await organization();
    await locate(id, SHOP_A);
    const east = await group(id, [SHOP_A]);
    expect(await store.organizationsOfScopes([id, east, randomUUID()])).toEqual(
      expect.arrayContaining([
        { organizationId: id, groupId: null },
        { organizationId: id, groupId: east },
      ]),
    );
    await dataSource.transaction(async (manager) => store.dropFromGroups(id, SHOP_A, manager));
    expect(await store.groupIdsOfBusinesses(id, [SHOP_A])).toEqual(new Map());
  });

  it('erasure nulls the account and keeps the organization', async () => {
    const id = await organization();
    await dataSource.transaction(async (manager) => store.forget(FOUNDER, manager));
    const row = await store.findById(id);
    expect(row).toEqual(
      expect.objectContaining({ ownerUserId: null, createdBy: null, status: 'active' }),
    );
    expect(await store.foundedBy(FOUNDER)).toEqual([]);
  });

  it('pages the admin list newest first', async () => {
    const ids = [await organization(), await organization(), await organization()];
    const first = await store.list(undefined, null, 2);
    expect(first.rows).toHaveLength(2);
    const [instant, last] = (first.nextCursor ?? '').split('|');
    const second = await store.list(
      undefined,
      { createdAt: new Date(instant ?? ''), id: last ?? '' },
      2,
    );
    expect([...first.rows, ...second.rows].map((row) => row.id).toSorted()).toEqual(ids.toSorted());
  });
});

describe('reach through the real RbacService', () => {
  function rbac(): RbacService {
    const parents = new RbacScopeParentRegistry();
    new OrganizationScopeParents(parents, store).onModuleInit();
    return new RbacService(
      dataSource.getRepository(UserRole),
      dataSource.getRepository(Role),
      dataSource,
      new MemoryCache(),
      new AuditService(dataSource),
      parents,
    );
  }

  it('a Manager at a location group edits that group’s locations only, while the organization is active', async () => {
    const service = rbac();
    const id = await organization();
    await locate(id, SHOP_A);
    await locate(id, SHOP_B);
    const east = await group(id, [SHOP_A]);
    await service.grant({ userId: REGIONAL, role: 'business.manager', scopeId: east }, FOUNDER);
    await service.grant({ userId: FOUNDER, role: 'business.owner', scopeId: id }, FOUNDER);

    expect(await service.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(true);
    expect(await service.can(REGIONAL, 'permission.business.edit', SHOP_B)).toBe(false);
    expect(await service.can(FOUNDER, 'permission.billing.manage', SHOP_B)).toBe(true);

    await dataSource.query(`UPDATE business_organizations SET status = 'closed' WHERE id = $1`, [
      id,
    ]);
    expect(await service.can(REGIONAL, 'permission.business.edit', SHOP_A)).toBe(false);
    expect(await service.can(FOUNDER, 'permission.business.edit', SHOP_B)).toBe(false);
  });
});

/* ------------------------------------------------- P101b · routing and membership */

describe('P101b — lead routing and membership SQL', () => {
  const routing = () => new LeadRoutingStore(dataSource);
  const LEAD = '99999999-5555-4000-8000-0000000000e1';
  const ASSIGNEE = '99999999-5555-4000-8000-0000000000e2';
  const route = (organizationId: string, sourceId: string, routedAt: Date) =>
    dataSource.transaction(async (manager) =>
      routing().insertRoute(
        {
          organizationId,
          source: 'service_lead',
          sourceId,
          businessId: SHOP_A,
          ruleIndex: 0,
          ruleName: 'North',
          assigneeUserId: ASSIGNEE,
          routedAt,
        },
        manager,
      ),
    );

  it('routes a lead once: the UNIQUE key turns the second insert into nothing', async () => {
    const id = await organization();
    expect(await route(id, LEAD, new Date())).not.toBeNull();
    expect(await route(id, LEAD, new Date())).toBeNull();
    const [count] = (await dataSource.query(
      `SELECT count(*)::int AS n FROM organization_lead_routes WHERE source_id = $1`,
      [LEAD],
    )) as { n: number }[];
    expect(count?.n).toBe(1);
    expect(await routing().routeOf('service_lead', LEAD)).toMatchObject({
      assigneeUserId: ASSIGNEE,
    });
    await expect(
      dataSource.query(
        `INSERT INTO organization_lead_routes (organization_id, source, source_id, business_id)
         VALUES ($1, 'carrier_pigeon', $2, $3)`,
        [id, randomUUID(), SHOP_A],
      ),
    ).rejects.toSatisfy((error) => violation(error) === 'organization_lead_routes_source_check');
  });

  it('replaces a rule set whole, resetting the round-robins, and keeps its positions', async () => {
    const id = await organization();
    const save = (name: string) =>
      dataSource.transaction(async (manager) =>
        routing().saveRouting(
          id,
          [{ name, when: [{ kind: 'distance', maxKm: 5 }], action: { kind: 'location_team' } }],
          { kind: 'location_team' },
          FOUNDER,
          manager,
        ),
      );
    await save('first');
    await dataSource.transaction(async (manager) => routing().setCursors(id, { '0': 2 }, manager));
    expect((await routing().routingOf(id))?.cursors).toEqual({ '0': 2 });
    await save('second');
    const row = await routing().routingOf(id);
    expect(row).toMatchObject({
      rules: [expect.objectContaining({ name: 'second' })],
      cursors: {},
    });
  });

  it('pages the log newest first by keyset, and erasure keeps the rows without the person', async () => {
    const id = await organization();
    const base = Date.parse('2026-10-01T09:00:00.000Z');
    for (let n = 0; n < 3; n += 1) await route(id, randomUUID(), new Date(base + n * 60_000));
    const first = await routing().routesOf(id, null, 2);
    expect(first.map((row) => row.routedAt.getTime())).toEqual([base + 120_000, base + 60_000]);
    const last = first.at(-1);
    const rest = await routing().routesOf(
      id,
      last === undefined ? null : { at: last.routedAt, id: last.id },
      2,
    );
    expect(rest.map((row) => row.routedAt.getTime())).toEqual([base]);

    expect(await routing().routesAssignedTo(ASSIGNEE)).toHaveLength(3);
    expect(
      await dataSource.transaction(async (manager) => routing().forget(ASSIGNEE, manager)),
    ).toBe(3);
    expect(await routing().routesAssignedTo(ASSIGNEE)).toEqual([]);
    expect(await routing().routesOf(id, null, 10)).toHaveLength(3);
  });

  it('names a listing’s organization while it is an active location of an active one', async () => {
    const id = await organization();
    const location = await locate(id, SHOP_A);
    expect(await store.activeOrganizationOfBusiness(SHOP_A)).toBe(id);
    expect(await store.activeOrganizationOfBusiness(SHOP_B)).toBeNull();
    await dataSource.query(
      `UPDATE business_organizations SET status = 'suspended', decided_at = now() WHERE id = $1`,
      [id],
    );
    expect(await store.activeOrganizationOfBusiness(SHOP_A)).toBeNull();
    await dataSource.query(`UPDATE business_organizations SET status = 'active' WHERE id = $1`, [
      id,
    ]);
    await dataSource.transaction(async (manager) =>
      store.endLocation(location.id, 'left', manager),
    );
    expect(await store.activeOrganizationOfBusiness(SHOP_A)).toBeNull();
  });

  it('answers each listing’s organization for a span from the membership’s own instants', async () => {
    const first = await organization();
    const second = await organization();
    const day = {
      from: new Date('2026-10-02T00:00:00.000Z'),
      until: new Date('2026-10-03T00:00:00.000Z'),
    };
    // Shop A: in `first` all day. Shop B: moved from `first` to `second` mid-day.
    // A third listing left before the day began; a fourth joined after it ended.
    const rows: [string, string, Date, Date | null, string][] = [
      [first, SHOP_A, new Date('2026-10-01T00:00:00Z'), null, 'active'],
      [first, SHOP_B, new Date('2026-10-01T00:00:00Z'), new Date('2026-10-02T12:00:00Z'), 'left'],
      [second, SHOP_B, new Date('2026-10-02T12:00:00Z'), null, 'active'],
      [
        first,
        LONE_BEFORE,
        new Date('2026-09-01T00:00:00Z'),
        new Date('2026-10-01T23:00:00Z'),
        'removed',
      ],
      [first, LONE_AFTER, new Date('2026-10-03T08:00:00Z'), null, 'active'],
    ];
    for (const [organizationId, businessId, joinedAt, endedAt, status] of rows) {
      await dataSource.query(
        `INSERT INTO organization_locations (organization_id, business_id, status, joined_at, ended_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [organizationId, businessId, status, joinedAt, endedAt],
      );
    }
    const answer = await store.organizationsOfBusinessesDuring(day.from, day.until);
    expect(Object.fromEntries(answer)).toEqual({ [SHOP_A]: first, [SHOP_B]: second });
  });
});
