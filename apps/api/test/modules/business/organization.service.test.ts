/**
 * `OrganizationService` (P101a · `ADS-3`; ADR-141): founding, the two-sided
 * consent a listing joins with, store codes, location groups, closing, an
 * administrator's decision, and the team's last Owner.
 */

import { describe, expect, it, vi } from 'vitest';

import { OrganizationService } from '../../../src/modules/business/organizations/organization.service.js';
import { fakeAudit, fakeDataSource } from '../group/support/group-fakes.js';
import { FakeOrganizationStore, organizationRow } from './support/organization-fakes.js';

const ORG = '0a0a0a0a-4444-4000-8000-000000000001';
const OTHER_ORG = '0a0a0a0a-4444-4000-8000-000000000002';
const SHOP_A = 'b0b0b0b0-4444-4000-8000-00000000000a';
const SHOP_B = 'b0b0b0b0-4444-4000-8000-00000000000b';
const FOUNDER = 'aaaaaaaa-4444-4000-8000-000000000001';
const STRANGER = 'aaaaaaaa-4444-4000-8000-000000000002';

interface Assignment {
  id: string;
  userId: string;
  role: string;
  scopeId: string;
  modules: string[];
  grantedAt: string;
}

function build(options: { teamManagerOf?: readonly string[] } = {}) {
  const store = new FakeOrganizationStore();
  store.seedOrganization(organizationRow({ id: ORG, ownerUserId: FOUNDER }));
  store.seedOrganization(organizationRow({ id: OTHER_ORG }));
  const assignments: Assignment[] = [
    {
      id: 'a-1',
      userId: FOUNDER,
      role: 'business.owner',
      scopeId: ORG,
      modules: [],
      grantedAt: '2026-10-01T00:00:00.000Z',
    },
  ];
  const teamManagerOf = new Set(options.teamManagerOf ?? [SHOP_A, SHOP_B]);
  const rbac = {
    grant: vi.fn(
      async (input: { userId: string; role: string; scopeId: string; modules?: string[] }) => {
        const row = {
          id: `a-${assignments.length + 1}`,
          userId: input.userId,
          role: input.role,
          scopeId: input.scopeId,
          modules: input.modules ?? [],
          grantedAt: '2026-10-01T00:00:00.000Z',
        };
        assignments.push(row);
        return row;
      },
    ),
    revoke: vi.fn(async (id: string) => {
      const index = assignments.findIndex((row) => row.id === id);
      assignments.splice(index, 1);
    }),
    assignmentsAt: vi.fn(async (scopeId: string) =>
      assignments.filter((row) => row.scopeId === scopeId),
    ),
    grantsOf: vi.fn(async (userId: string) =>
      assignments
        .filter((row) => row.userId === userId)
        .map((row) => ({ role: row.role, scopeId: row.scopeId, modules: row.modules })),
    ),
    can: vi.fn(async (_userId: string, _permission: string, scopeId: string) =>
      teamManagerOf.has(scopeId),
    ),
  };
  const businesses = {
    findById: vi.fn(async (id: string) => ({
      id,
      status: 'published',
      name: `Shop ${id.slice(-1)}`,
    })),
    findManyWithPins: vi.fn(
      async (ids: string[]) =>
        new Map(ids.map((id) => [id, { row: { name: `Shop ${id.slice(-1)}` } }])),
    ),
  };
  const audit = fakeAudit();
  const service = new OrganizationService(
    fakeDataSource(),
    store as never,
    businesses as never,
    audit as never,
    rbac as never,
  );
  return { service, store, rbac, audit, assignments };
}

describe('OrganizationService (TASK-101a)', () => {
  it('founds an active organization and grants the founder Owner at it, after the insert', async () => {
    const { service, rbac, audit } = build();
    const created = await service.create({ name: 'Bagel Co' }, FOUNDER);
    expect(created).toEqual(
      expect.objectContaining({ name: 'Bagel Co', status: 'active', locationCount: 0 }),
    );
    expect(rbac.grant).toHaveBeenCalledWith(
      { userId: FOUNDER, role: 'business.owner', scopeId: created.id },
      FOUNDER,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'organization.create' }),
      {},
    );
  });

  it('adds a listing only when the caller also manages that listing’s team (q956)', async () => {
    const { service } = build({ teamManagerOf: [SHOP_A] });
    await expect(service.addLocation(ORG, { businessId: SHOP_B }, FOUNDER)).rejects.toMatchObject({
      reason: 'not_business_team',
    });
    const added = await service.addLocation(
      ORG,
      { businessId: SHOP_A, storeCode: 'NYC-01' },
      FOUNDER,
    );
    expect(added).toEqual(
      expect.objectContaining({
        businessId: SHOP_A,
        storeCode: 'NYC-01',
        status: 'active',
        businessName: 'Shop a',
      }),
    );
  });

  it('keeps a listing in one organization and a store code to one location (q957)', async () => {
    const { service, store } = build();
    store.seedLocation(OTHER_ORG, SHOP_B);
    await expect(service.addLocation(ORG, { businessId: SHOP_B }, FOUNDER)).rejects.toMatchObject({
      reason: 'in_other_organization',
    });
    await service.addLocation(ORG, { businessId: SHOP_A, storeCode: 'NYC-01' }, FOUNDER);
    await expect(service.addLocation(ORG, { businessId: SHOP_A }, FOUNDER)).rejects.toMatchObject({
      reason: 'already_location',
    });
    const other = store.seedLocation(ORG, 'b0b0b0b0-4444-4000-8000-00000000000c');
    await expect(service.updateLocation(ORG, other.id, 'nyc-01', FOUNDER)).rejects.toMatchObject({
      reason: 'store_code_taken',
    });
  });

  it('refuses a location for a suspended organization', async () => {
    const { service, store } = build();
    await store.update(ORG, { status: 'suspended' });
    await expect(service.addLocation(ORG, { businessId: SHOP_A }, FOUNDER)).rejects.toMatchObject({
      reason: 'not_active',
    });
  });

  it('a group holds only active locations, and a removed location leaves its groups', async () => {
    const { service, store } = build();
    const location = store.seedLocation(ORG, SHOP_A);
    const group = await service.createGroup(ORG, 'East', FOUNDER);
    await expect(
      service.setGroupMembers(ORG, group.id, [SHOP_A, SHOP_B], FOUNDER),
    ).rejects.toMatchObject({
      reason: 'not_a_location',
    });
    expect((await service.setGroupMembers(ORG, group.id, [SHOP_A], FOUNDER)).businessIds).toEqual([
      SHOP_A,
    ]);
    await service.removeLocation(ORG, location.id, FOUNDER);
    expect(store.members).toEqual([]);
    expect((await service.groups(ORG, FOUNDER)).items[0]?.businessIds).toEqual([]);
  });

  it('closing lets every location go and cannot be undone', async () => {
    const { service, store } = build();
    store.seedLocation(ORG, SHOP_A);
    store.seedLocation(ORG, SHOP_B);
    await service.close(ORG, FOUNDER);
    expect(store.locations.every((row) => row.status === 'removed')).toBe(true);
    await expect(service.decide(ORG, 'reinstate', undefined, 'staff')).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
  });

  it('an administrator suspends and reinstates, from the right states only', async () => {
    const { service } = build();
    await expect(service.decide(ORG, 'reinstate', undefined, 'staff')).rejects.toMatchObject({
      reason: 'illegal_transition',
    });
    expect((await service.decide(ORG, 'suspend', 'Chargebacks', 'staff')).status).toBe('suspended');
    expect((await service.decide(ORG, 'reinstate', undefined, 'staff')).status).toBe('active');
  });

  it('grants business roles only, at the organization or one of its own groups', async () => {
    const { service, store } = build();
    const foreign = store.seedGroup(OTHER_ORG, []);
    await expect(
      service.grant(ORG, { userId: STRANGER, role: 'network.admin' }, FOUNDER),
    ).rejects.toMatchObject({
      reason: 'role_refused',
    });
    await expect(
      service.grant(
        ORG,
        { userId: STRANGER, role: 'business.manager', locationGroupId: foreign.id },
        FOUNDER,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });
    const own = store.seedGroup(ORG, []);
    const granted = await service.grant(
      ORG,
      { userId: STRANGER, role: 'business.manager', locationGroupId: own.id, modules: ['listing'] },
      FOUNDER,
    );
    expect(granted).toEqual(
      expect.objectContaining({
        role: 'business.manager',
        locationGroupId: own.id,
        modules: ['listing'],
      }),
    );
  });

  it('keeps the last Owner at the organization', async () => {
    const { service } = build();
    await expect(service.revoke(ORG, 'a-1', FOUNDER)).rejects.toMatchObject({
      reason: 'last_owner',
    });
    const second = await service.grant(ORG, { userId: STRANGER, role: 'business.owner' }, FOUNDER);
    await service.revoke(ORG, second.id, FOUNDER);
    await service.grant(ORG, { userId: STRANGER, role: 'business.owner' }, FOUNDER);
    await service.revoke(ORG, 'a-1', FOUNDER);
  });

  it('is a 404 to anybody holding nothing at it, and lists what an account holds', async () => {
    const { service, store } = build();
    const group = store.seedGroup(ORG, []);
    await expect(service.read(ORG, STRANGER)).rejects.toMatchObject({ reason: 'not_found' });
    await service.grant(
      ORG,
      { userId: STRANGER, role: 'business.analyst', locationGroupId: group.id },
      FOUNDER,
    );
    expect((await service.read(ORG, STRANGER)).id).toBe(ORG);
    expect(await service.mine(STRANGER)).toEqual({
      // A group grant reaches its locations, never the organization itself (P101e).
      items: [
        expect.objectContaining({ roles: [], locationGroupIds: [group.id], permissions: [] }),
      ],
    });
  });

  it('answers the permissions an organization grant confers there, modules narrowed (P101e)', async () => {
    const { service } = build();
    const [owner] = (await service.mine(FOUNDER)).items;
    expect(owner?.permissions).toEqual(
      expect.arrayContaining([
        'permission.team.manage',
        'permission.business.edit',
        'permission.marketing.manage',
      ]),
    );
    await service.grant(
      ORG,
      { userId: STRANGER, role: 'business.manager', modules: ['listing'] },
      FOUNDER,
    );
    const [narrowed] = (await service.mine(STRANGER)).items;
    expect(narrowed?.permissions).toContain('permission.business.edit');
    expect(narrowed?.permissions).not.toContain('permission.marketing.manage');
    expect(narrowed?.permissions).toEqual([...(narrowed?.permissions ?? [])].toSorted());
  });

  it('lets a listing leave on its own, and names the organization it is in', async () => {
    const { service, store } = build();
    store.seedLocation(ORG, SHOP_A, 'NYC-01');
    expect((await service.organizationOf(SHOP_A)).storeCode).toBe('NYC-01');
    await service.leave(SHOP_A, FOUNDER);
    expect(store.locations[0]?.status).toBe('left');
    await expect(service.leave(SHOP_A, FOUNDER)).rejects.toMatchObject({
      reason: 'not_a_location',
    });
  });

  it('lists every location for an administrator who holds nothing there (P101f)', async () => {
    const { service, store } = build();
    store.seedLocation(ORG, SHOP_A, 'NYC-01');
    const listed = await service.adminLocations(ORG);
    expect(listed.items.map((row) => row.storeCode)).toEqual(['NYC-01']);
    await expect(
      service.adminLocations('00000000-0000-4000-8000-000000000999'),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});
