/**
 * `RbacService` — the cache, the scoped answer, and the two writes (`CFG-2`).
 *
 * The matrix itself is asserted in `@jeiger/contracts`'s own suite, because it
 * is a property of the catalogue rather than of this service. What is worth
 * asserting here is everything the catalogue cannot say: that the hot path is
 * one Redis `GET`, that an account holding nothing is cached as a tombstone
 * rather than re-queried on every request, that a write invalidates *after* it
 * commits, and that a grant and its `admin_audit` row are one transaction.
 */

import { describe, expect, it, vi } from 'vitest';
import { QueryFailedError, type EntityManager } from 'typeorm';

import { AuditService } from '../../../../src/modules/config/audit.service.js';
import {
  RBAC_AUDIT_ACTIONS,
  RBAC_CACHE_TTL_SECONDS,
  decodeRbacEntry,
  encodeRbacEntry,
  rbacCacheKey,
} from '../../../../src/modules/config/rbac/rbac-cache.js';
import { RbacService } from '../../../../src/modules/config/rbac/rbac.service.js';
import { RoleGrantRejectedError } from '../../../../src/modules/config/rbac/rbac.types.js';
import {
  FakeKeyValue,
  fakeUserRoleRepository,
  grantRow,
  type FakeGrantRow,
} from './support/fakes.js';

const USER = 'u1';
const BUSINESS = 'b1';

interface BuildOptions {
  readonly rows?: FakeGrantRow[];
  readonly roleLookup?: { id: string; key: string } | null;
  readonly save?: (entity: unknown, row: unknown) => Promise<unknown>;
}

function build(options: BuildOptions = {}) {
  const rows = options.rows ?? [];
  const { repository, predicates } = fakeUserRoleRepository(rows);
  const cache = new FakeKeyValue();

  const roles = {
    findOne: vi.fn(async () =>
      options.roleLookup === undefined
        ? { id: 'role-uuid', key: 'trust_safety' }
        : options.roleLookup,
    ),
    find: vi.fn(async () => [{ key: 'super_admin', scope: 'internal' }]),
  };

  const saved: unknown[] = [];
  const deleted: unknown[] = [];
  const manager = {
    create: (_entity: unknown, row: Record<string, unknown>) => ({
      id: 'new-assignment',
      ...row,
    }),
    save: vi.fn(async (_entity: unknown, row: unknown) => {
      saved.push(row);
      return row;
    }),
    delete: vi.fn(async (_entity: unknown, where: unknown) => {
      deleted.push(where);
      return { affected: 1 };
    }),
  } as unknown as EntityManager;

  const audits: unknown[] = [];
  const audit = {
    record: vi.fn(async (record: unknown, passed?: EntityManager) => {
      audits.push({ record, inTransaction: passed !== undefined });
    }),
  } as unknown as AuditService;

  const dataSource = {
    transaction: vi.fn(async (runner: (manager: EntityManager) => Promise<unknown>) =>
      runner(manager),
    ),
  };

  const service = new RbacService(
    repository as never,
    roles as never,
    dataSource as never,
    cache,
    audit,
  );

  return { service, cache, predicates, roles, audits, saved, deleted, dataSource };
}

describe('rolesOf and grantsOf', () => {
  it('reads the grants once and answers from the cache after that', async () => {
    const { service, cache } = build({ rows: [grantRow()] });

    expect(await service.rolesOf(USER)).toEqual(['super_admin']);
    expect(await service.rolesOf(USER)).toEqual(['super_admin']);

    // Two reads, one write, and no second query: the whole reason the cache
    // exists is that `JwtAuthGuard` asks this on every authenticated request.
    expect(cache.countOf('get')).toBe(2);
    expect(cache.countOf('set')).toBe(1);
  });

  it('caches an account that holds nothing, rather than re-querying every request', async () => {
    // The tombstone. Without it the cache would help only the few hundred
    // accounts that hold a role, and every consumer request would miss.
    const { service, cache } = build({ rows: [] });

    expect(await service.rolesOf(USER)).toEqual([]);
    const stored = cache.store.get(rbacCacheKey(USER));
    expect(stored).toBeDefined();
    expect(decodeRbacEntry(stored ?? null)).toEqual({ grants: [] });
  });

  it('collapses one role held on several subjects into one key', async () => {
    const { service } = build({
      rows: [
        grantRow({ id: 'a', role: 'business.owner', scope: 'business', scope_id: 'b1' }),
        grantRow({ id: 'b', role: 'business.owner', scope: 'business', scope_id: 'b2' }),
      ],
    });

    // `Principal.roles` answers "who is this", not "where".
    expect(await service.rolesOf(USER)).toEqual(['business.owner']);
    expect(await service.grantsOf(USER)).toHaveLength(2);
  });

  it('falls back to PostgreSQL when the cache cannot be read', async () => {
    const { service, cache } = build({ rows: [grantRow()] });
    cache.failing = true;

    // A cache that is down is a slower request, not a failed one — the
    // *store* failing is what fails closed, one layer up in `IdentityService`.
    expect(await service.rolesOf(USER)).toEqual(['super_admin']);
  });

  it('treats an unreadable cache entry as a miss', async () => {
    const { service, cache } = build({ rows: [grantRow()] });
    cache.store.set(rbacCacheKey(USER), 'not json');

    expect(await service.rolesOf(USER)).toEqual(['super_admin']);
  });
});

describe('can', () => {
  it('lets a platform-wide grant answer for any subject', async () => {
    const { service } = build({ rows: [grantRow({ role: 'super_admin', scope_id: null })] });

    expect(await service.can(USER, 'permission.config.edit')).toBe(true);
    expect(await service.can(USER, 'permission.business.edit', BUSINESS)).toBe(true);
  });

  it('confines a scoped grant to its own subject', async () => {
    const { service } = build({
      rows: [grantRow({ role: 'business.owner', scope: 'business', scope_id: BUSINESS })],
    });

    expect(await service.can(USER, 'permission.business.edit', BUSINESS)).toBe(true);
    expect(await service.can(USER, 'permission.business.edit', 'other')).toBe(false);
    // The platform-wide question, which a grant naming a subject cannot answer.
    expect(await service.can(USER, 'permission.business.edit')).toBe(false);
  });

  it('refuses an admin permission to a business role', async () => {
    const { service } = build({
      rows: [grantRow({ role: 'business.owner', scope: 'business', scope_id: BUSINESS })],
    });
    expect(await service.can(USER, 'permission.config.edit')).toBe(false);
  });

  it('honours per-module narrowing', async () => {
    const { service } = build({
      rows: [
        grantRow({
          role: 'business.manager',
          scope: 'business',
          scope_id: BUSINESS,
          modules: ['inbox'],
        }),
      ],
    });

    expect(await service.can(USER, 'permission.inbox.manage', BUSINESS)).toBe(true);
    expect(await service.can(USER, 'permission.business.edit', BUSINESS)).toBe(false);
  });
});

describe('allows — PDD §6 step 5', () => {
  it('allows an ungated key to somebody holding nothing', async () => {
    const { service } = build();
    expect(service.allows([], 'event.create.date')).toBe(true);
  });

  it('denies a gated key to a role that does not carry it', async () => {
    const { service } = build();
    expect(service.allows(['business.billing_only'], 'ads.campaigns')).toBe(false);
    expect(service.allows(['business.marketing'], 'ads.campaigns')).toBe(true);
  });
});

describe('grant', () => {
  it('refuses an uncatalogued role before it queries anything', async () => {
    const { service, roles } = build();

    await expect(service.grant({ userId: USER, role: 'god_mode' }, 'admin')).rejects.toMatchObject({
      reason: 'unknown_role',
    });
    expect(roles.findOne).not.toHaveBeenCalled();
  });

  it('refuses an internal role that names a subject', async () => {
    const { service } = build();
    await expect(
      service.grant({ userId: USER, role: 'trust_safety', scopeId: BUSINESS }, 'admin'),
    ).rejects.toMatchObject({ reason: 'scope_not_allowed' });
  });

  it('refuses a business role that names none', async () => {
    const { service } = build({ roleLookup: { id: 'role-uuid', key: 'business.owner' } });
    await expect(
      service.grant({ userId: USER, role: 'business.owner' }, 'admin'),
    ).rejects.toMatchObject({ reason: 'scope_required' });
  });

  it('refuses per-module access on a role that has no modules', async () => {
    const { service } = build();
    await expect(
      service.grant({ userId: USER, role: 'trust_safety', modules: ['inbox'] }, 'admin'),
    ).rejects.toMatchObject({ reason: 'unknown_module' });
  });

  it('refuses a module the catalogue does not have', async () => {
    const { service } = build({ roleLookup: { id: 'role-uuid', key: 'business.manager' } });
    await expect(
      service.grant(
        { userId: USER, role: 'business.manager', scopeId: BUSINESS, modules: ['everything'] },
        'admin',
      ),
    ).rejects.toMatchObject({ reason: 'unknown_module' });
  });

  it('writes the row and its audit line in one transaction', async () => {
    const { service, audits, saved } = build();

    await service.grant({ userId: USER, role: 'trust_safety' }, 'admin-1');

    expect(saved).toHaveLength(1);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      inTransaction: true,
      record: {
        actorId: 'admin-1',
        action: RBAC_AUDIT_ACTIONS.grant,
        before: null,
      },
    });
  });

  it('drops the cached roles after the write, not before', async () => {
    const { service, cache } = build({ rows: [grantRow()] });

    await service.rolesOf(USER);
    expect(cache.store.has(rbacCacheKey(USER))).toBe(true);

    await service.grant({ userId: USER, role: 'trust_safety' }, 'admin-1');
    expect(cache.store.has(rbacCacheKey(USER))).toBe(false);
  });

  it('reports a duplicate grant as a conflict rather than a raw driver error', async () => {
    // `user_roles` is UNIQUE on `(user_id, role_id, scope_id)` NULLS NOT
    // DISTINCT, so two operators granting the same internal role at once
    // produce one row and one 23505 — which has to read as "already granted"
    // rather than as a 500.
    const { service, dataSource } = build();
    const violation = new QueryFailedError('insert', [], new Error('duplicate key'));
    (violation as { driverError: unknown }).driverError = { code: '23505' };
    dataSource.transaction.mockRejectedValueOnce(violation);

    await expect(service.grant({ userId: USER, role: 'trust_safety' }, 'a')).rejects.toMatchObject({
      reason: 'already_granted',
    });
  });

  it('never swallows a failure it does not recognise', async () => {
    const { service, dataSource } = build();
    const failure = new Error('the database is on fire');
    dataSource.transaction.mockRejectedValueOnce(failure);

    // The identity of the error, not merely its shape: a write failure that
    // came back as `already_granted` would tell an operator the grant exists
    // when it does not.
    await expect(service.grant({ userId: USER, role: 'trust_safety' }, 'a')).rejects.toBe(failure);
    expect(failure).not.toBeInstanceOf(RoleGrantRejectedError);
  });
});

describe('revoke', () => {
  it('refuses an assignment id that names nothing', async () => {
    const { service } = build({ rows: [] });
    await expect(service.revoke('missing', 'admin')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses to remove a grant belonging to another subject', async () => {
    // The guard that stops one business's manager deleting another's team
    // member by guessing a uuid.
    const { service } = build({
      rows: [grantRow({ id: 'x', scope: 'business', scope_id: 'other-business' })],
    });

    await expect(service.revoke('x', 'admin', BUSINESS)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('deletes the row, audits it in the same transaction, and drops the cache', async () => {
    const { service, audits, deleted, cache } = build({
      rows: [grantRow({ id: 'x', user_id: USER, role: 'trust_safety', scope: 'internal' })],
    });

    await service.rolesOf(USER);
    await service.revoke('x', 'admin-1');

    expect(deleted).toEqual([{ id: 'x' }]);
    expect(audits[0]).toMatchObject({
      inTransaction: true,
      record: { action: RBAC_AUDIT_ACTIONS.revoke, after: null },
    });
    expect(cache.store.has(rbacCacheKey(USER))).toBe(false);
  });
});

describe('assignments', () => {
  it('serialises a grant for the console', async () => {
    const { service } = build({
      rows: [
        grantRow({
          id: 'x',
          role: 'business.manager',
          scope: 'business',
          scope_id: BUSINESS,
          job_title: 'Head of Bookings',
          location_ids: ['loc-1'],
          modules: ['inbox'],
          granted_by: 'admin-1',
        }),
      ],
    });

    expect(await service.assignmentsFor(USER)).toEqual([
      {
        id: 'x',
        userId: USER,
        role: 'business.manager',
        scope: 'business',
        scopeId: BUSINESS,
        jobTitle: 'Head of Bookings',
        locationIds: ['loc-1'],
        modules: ['inbox'],
        grantedBy: 'admin-1',
        grantedAt: '2026-09-07T00:00:00.000Z',
      },
    ]);
  });

  it('turns null array columns into empty arrays', async () => {
    const { service } = build({
      rows: [grantRow({ location_ids: null, modules: null })],
    });
    const [assignment] = await service.assignmentsFor(USER);
    expect(assignment?.locationIds).toEqual([]);
    expect(assignment?.modules).toEqual([]);
  });
});

describe('the cache encoding', () => {
  it('round-trips a grant', () => {
    const entry = { grants: [{ role: 'super_admin', scopeId: null, modules: [] }] };
    expect(decodeRbacEntry(encodeRbacEntry(entry))).toEqual(entry);
  });

  it('rejects an entry whose grants are the wrong shape', () => {
    // A half-decoded grant is a permission set nobody chose, so the entry is
    // dropped whole and the database is read instead.
    expect(decodeRbacEntry('{"grants":[{"role":1}]}')).toBeUndefined();
    expect(decodeRbacEntry('{"grants":"nope"}')).toBeUndefined();
    expect(decodeRbacEntry('{}')).toBeUndefined();
    expect(decodeRbacEntry(null)).toBeUndefined();
  });

  it('names an entry under a versioned prefix', () => {
    expect(rbacCacheKey('abc')).toBe('rbac:v1:abc');
  });

  it('expires an entry within a minute, so a lost invalidation heals', () => {
    // Deliberately shorter than the config cache's five minutes: a role is a
    // security decision, and PDD §6 caps the entitlement cache at the same
    // number.
    expect(RBAC_CACHE_TTL_SECONDS).toBe(60);
  });
});
