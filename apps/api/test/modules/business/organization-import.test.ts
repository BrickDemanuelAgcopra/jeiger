/**
 * TASK-101a's acceptance — **bulk import** (P101a · `ADS-3`; ADR-141 §3).
 *
 * The real `OrganizationImportService` over an in-memory organization store,
 * with the real `RbacService` and scope-parent registry deciding who may edit
 * each location (so a location-group manager's file is refused at the
 * locations outside their group), a scripted `can()` for `highlights` and
 * `branding`, and recording doubles of the listing services the apply writes
 * through. The claims:
 *
 * 1. validating writes **nothing** to any listing, names every refused row by
 *    record and column, and stores only the rows that passed;
 * 2. applying writes each passed row **through the listing's own services**,
 *    one section at a time — a section the service refuses is recorded with
 *    its words and the rest carry on;
 * 3. a location that left between the two acts is refused at apply;
 * 4. an import applies once.
 */

import { describe, expect, it, vi } from 'vitest';

import { OrganizationScopeParents } from '../../../src/modules/business/organizations/organization-contributors.js';
import { OrganizationRejectedError } from '../../../src/modules/business/organizations/organization.errors.js';
import { OrganizationImportService } from '../../../src/modules/business/organizations/organization-import.service.js';
import { HoursRejectedError } from '../../../src/modules/business/hours/hours.service.js';
import { BusinessRejectedError } from '../../../src/modules/business/listing/business.service.js';
import { RbacScopeParentRegistry } from '../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { FakeKeyValue, fakeUserRoleRepository, grantRow } from '../config/rbac/support/fakes.js';
import { fakeAudit, fakeConfig, fakeDataSource } from '../group/support/group-fakes.js';
import { FakeOrganizationStore, organizationRow } from './support/organization-fakes.js';

const ORG = '0a0a0a0a-3333-4000-8000-000000000001';
const GROUP_EAST = '0d0d0d0d-3333-4000-8000-000000000001';
const SHOP_A = 'b0b0b0b0-3333-4000-8000-00000000000a';
const SHOP_B = 'b0b0b0b0-3333-4000-8000-00000000000b';
const SHOP_C = 'b0b0b0b0-3333-4000-8000-00000000000c';
const STRANGER_SHOP = 'b0b0b0b0-3333-4000-8000-00000000000f';

const OWNER = 'aaaaaaaa-3333-4000-8000-000000000001';
const REGIONAL = 'aaaaaaaa-3333-4000-8000-000000000002';

function importer(userId: string) {
  return { userId, context: { userId, audience: 'business' as const } };
}

function build(options: { entitled?: readonly string[] } = {}) {
  const { repository } = fakeUserRoleRepository([
    grantRow({
      id: 'g-1',
      user_id: OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: ORG,
    }),
    grantRow({
      id: 'g-2',
      user_id: REGIONAL,
      role: 'business.manager',
      scope: 'business',
      scope_id: GROUP_EAST,
    }),
    // The founder also owns the flagship outright — a grant that survives the
    // flagship leaving, so only the apply's own re-check can refuse it.
    grantRow({
      id: 'g-3',
      user_id: OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: SHOP_A,
    }),
  ]);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );

  const store = new FakeOrganizationStore();
  store.seedOrganization(organizationRow({ id: ORG }));
  const locationA = store.seedLocation(ORG, SHOP_A, 'NYC-01');
  store.seedLocation(ORG, SHOP_B, 'NYC-02');
  store.seedLocation(ORG, SHOP_C, null);
  store.seedGroup(ORG, [SHOP_A], GROUP_EAST);
  new OrganizationScopeParents(parents, store as never).onModuleInit();

  const entitled = new Set(options.entitled ?? ['highlights', 'branding']);
  const resolver = {
    can: vi.fn(async (_context: unknown, key: string) => ({ allowed: entitled.has(key) })),
  };
  const businesses = { update: vi.fn(async () => ({})), setHighlights: vi.fn(async () => []) };
  const hours = {
    setWeeklyHours: vi.fn(async () => ({})),
    putSpecialHours: vi.fn(async () => ({})),
  };
  const branding = { set: vi.fn(async () => ({})) };
  const businessStore = { categoryIdsOf: vi.fn(async () => ['cat-1']) };

  const service = new OrganizationImportService(
    fakeDataSource(),
    store as never,
    businessStore as never,
    businesses as never,
    hours as never,
    branding as never,
    rbac,
    resolver as never,
    fakeConfig({ 'enterprise.import_max_rows': 10 }) as never,
    fakeAudit() as never,
  );
  const writes = () =>
    businesses.update.mock.calls.length +
    businesses.setHighlights.mock.calls.length +
    hours.setWeeklyHours.mock.calls.length +
    hours.putSpecialHours.mock.calls.length +
    branding.set.mock.calls.length;
  return { service, store, businesses, hours, branding, resolver, writes, locationA };
}

const FILE = [
  'location,description,phone,hours,highlights,cta_action,cta_label',
  'NYC-01,Bagels since 1990,+12125550101,mon=07:00-15:00;sun=closed,patio,book,Book a table',
  `nyc-02,,,tue=08:00-12:00,,,`,
  `${SHOP_C},New description,,,,,`,
  'LA-01,,,mon=closed,,,',
  `${STRANGER_SHOP},,,mon=closed,,,`,
  'NYC-02,,not-a-phone,,,,',
].join('\r\n');

describe('organization bulk import (TASK-101a acceptance)', () => {
  it('validating names every refused row and writes nothing to any listing', async () => {
    const { service, writes } = build();
    const result = await service.create(ORG, FILE, importer(OWNER));

    expect(writes()).toBe(0);
    expect(result.status).toBe('validated');
    expect(result.rows.map((row) => [row.record, row.businessId, row.sections])).toEqual([
      [2, SHOP_A, ['profile', 'hours', 'highlights', 'cta']],
      [3, SHOP_B, ['hours']],
      [4, SHOP_C, ['profile']],
    ]);
    expect(
      result.problems.map((problem) => [problem.record, problem.column, problem.code]),
    ).toEqual([
      [5, 'location', 'unknown_location'],
      [6, 'location', 'unknown_location'],
      [7, 'phone', 'invalid'],
    ]);
  });

  it('refuses the locations a location-group manager may not edit', async () => {
    const { service } = build();
    const result = await service.create(ORG, FILE, importer(REGIONAL));
    expect(result.rows.map((row) => row.businessId)).toEqual([SHOP_A]);
    expect(
      result.problems.filter((problem) => problem.code === 'not_permitted').map((p) => p.record),
    ).toEqual([3, 4]);
  });

  it('asks highlights and branding of the importer for the row that sets them', async () => {
    const { service, resolver } = build({ entitled: ['highlights'] });
    const result = await service.create(ORG, FILE, importer(OWNER));
    expect(result.rows.map((row) => row.record)).toEqual([3, 4]);
    expect(result.problems[0]).toEqual(
      expect.objectContaining({ record: 2, column: 'cta_action', code: 'not_entitled' }),
    );
    expect(resolver.can).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER, categoryIds: ['cat-1'] }),
      'branding',
      { consume: false },
    );
  });

  it('a store code and a business id naming one listing are one row, not two', async () => {
    const { service } = build();
    const result = await service.create(
      ORG,
      ['location,hours', 'NYC-01,mon=closed', `${SHOP_A},tue=closed`].join('\n'),
      importer(OWNER),
    );
    expect(result.rows.map((row) => row.record)).toEqual([2]);
    expect(result.problems).toEqual([
      expect.objectContaining({ record: 3, code: 'duplicate_location' }),
    ]);
  });

  it('applies each passed row through the listing’s own services, one section at a time', async () => {
    const { service, businesses, hours, branding } = build();
    const validated = await service.create(ORG, FILE, importer(OWNER));
    hours.setWeeklyHours
      .mockImplementationOnce(async () => ({}))
      .mockImplementationOnce(async () => {
        throw new HoursRejectedError('overlap', 'Two opening times on day 2 overlap.');
      });
    businesses.setHighlights.mockImplementationOnce(async () => {
      throw new BusinessRejectedError('unknown_highlight', '"patio" is not a defined highlight.');
    });

    const applied = await service.apply(ORG, validated.id, importer(OWNER));

    expect(applied.status).toBe('applied');
    expect(applied.results).toEqual([
      {
        record: 2,
        businessId: SHOP_A,
        outcome: 'partial',
        applied: ['profile', 'hours', 'cta'],
        refused: [{ section: 'highlights', message: '"patio" is not a defined highlight.' }],
      },
      {
        record: 3,
        businessId: SHOP_B,
        outcome: 'refused',
        applied: [],
        refused: [{ section: 'hours', message: 'Two opening times on day 2 overlap.' }],
      },
      { record: 4, businessId: SHOP_C, outcome: 'applied', applied: ['profile'], refused: [] },
    ]);
    expect(businesses.update).toHaveBeenCalledWith(
      SHOP_A,
      { description: 'Bagels since 1990', phone: '+12125550101' },
      OWNER,
    );
    expect(hours.setWeeklyHours).toHaveBeenCalledWith(
      SHOP_A,
      { '1': [{ opens: '07:00', closes: '15:00' }], '0': [] },
      OWNER,
    );
    expect(branding.set).toHaveBeenCalledWith(
      SHOP_A,
      { cta: { action: 'book', label: 'Book a table' } },
      OWNER,
    );
    expect(businesses.update).toHaveBeenCalledWith(
      SHOP_C,
      { description: 'New description' },
      OWNER,
    );
  });

  it('refuses at apply a location that left after the file was validated', async () => {
    const { service, store, businesses, locationA } = build();
    const validated = await service.create(ORG, FILE, importer(OWNER));
    await store.endLocation(locationA.id, 'left');

    const applied = await service.apply(ORG, validated.id, importer(OWNER));
    expect(applied.results?.[0]).toEqual(
      expect.objectContaining({ record: 2, outcome: 'refused', applied: [] }),
    );
    expect(businesses.update).not.toHaveBeenCalledWith(SHOP_A, expect.anything(), OWNER);
  });

  it('applies once, and a discarded file never applies', async () => {
    const { service, writes } = build();
    const first = await service.create(ORG, FILE, importer(OWNER));
    await service.apply(ORG, first.id, importer(OWNER));
    const after = writes();
    await expect(service.apply(ORG, first.id, importer(OWNER))).rejects.toMatchObject({
      reason: 'import_not_open',
    });
    expect(writes()).toBe(after);

    const second = await service.create(ORG, FILE, importer(OWNER));
    await service.discard(ORG, second.id, OWNER);
    await expect(service.apply(ORG, second.id, importer(OWNER))).rejects.toBeInstanceOf(
      OrganizationRejectedError,
    );
    expect(writes()).toBe(after);
  });

  it('refuses a file for a suspended organization, and an import from another organization', async () => {
    const { service, store } = build();
    const validated = await service.create(ORG, FILE, importer(OWNER));
    await expect(
      service.read('0a0a0a0a-3333-4000-8000-0000000000ff', validated.id),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
    await store.update(ORG, { status: 'suspended' });
    await expect(service.create(ORG, FILE, importer(OWNER))).rejects.toMatchObject({
      reason: 'not_active',
    });
    await expect(service.apply(ORG, validated.id, importer(OWNER))).rejects.toMatchObject({
      reason: 'not_active',
    });
  });

  it('stores a whole-file refusal as one problem and no rows', async () => {
    const { service } = build();
    const result = await service.create(ORG, 'location,photos\nNYC-01,x.jpg', importer(OWNER));
    expect(result.rows).toEqual([]);
    expect(result.problems).toEqual([
      expect.objectContaining({ record: 1, code: 'unknown_column' }),
    ]);
  });
});

describe('the administrator’s read (P101f)', () => {
  it('lists an organization’s uploads with their counts, and refuses an unknown one', async () => {
    const { service } = build();
    await service.create(ORG, FILE, importer(OWNER));
    const listed = await service.adminList(ORG);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ status: 'validated' });
    await expect(service.adminList('00000000-0000-4000-8000-000000000999')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});
