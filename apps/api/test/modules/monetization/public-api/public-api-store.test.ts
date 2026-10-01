/**
 * `PublicApiStore` — the row mappers and the branches around them.
 *
 * The SQL runs against PostgreSQL in the integration suite; this file holds
 * the half a database cannot show: `bigint` text becomes numbers at this edge,
 * nullable columns stay `null`, a missing row is `null` rather than a crash, a
 * join reads the application's aliased columns and the plan's JSON, and the
 * two writes that must not run twice (`upsertDaily` with nothing, `revoke` of
 * a revoked credential) say so.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';

import { PublicApiStore } from '../../../../src/modules/monetization/public-api/public-api.store.js';
import { ACTOR, APPLICATION, BUSINESS, PLAN } from './support/public-api-fakes.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

type Handler = (sql: string, params: readonly unknown[]) => unknown[];

interface Harness {
  readonly store: PublicApiStore;
  readonly manager: EntityManager;
  readonly calls: Call[];
}

function harness(handler: Handler = () => []): Harness {
  const calls: Call[] = [];
  const query = async (sql: string, params: readonly unknown[] = []) => {
    calls.push({ sql, params });
    return handler(sql, params);
  };
  const manager = { query } as never as EntityManager;
  const dataSource = {
    manager,
    transaction: async <T>(work: (m: EntityManager) => Promise<T>) => work(manager),
  } as never as DataSource;
  return { store: new PublicApiStore(dataSource), manager, calls };
}

const CREATED = '2026-09-01T10:00:00.000Z';

const RAW_PLAN = {
  id: PLAN,
  slug: 'base',
  name: 'Base',
  description: null,
  status: 'active',
  included_calls_per_month: '1000',
  rate_limit_per_minute: '60',
  scopes: ['places:read'],
  fields_json: { places: ['name'] },
  price_minor: '2500',
  currency: 'USD',
  created_at: new Date(CREATED),
  updated_at: CREATED,
};

const RAW_APPLICATION = {
  id: APPLICATION,
  business_id: BUSINESS,
  api_plan_id: PLAN,
  name: 'CRM sync',
  description: 'nightly',
  status: 'suspended',
  suspended_reason: 'abuse',
  suspended_at: CREATED,
  billing_status: 'current',
  api_version: '1',
  created_by: null,
  created_at: CREATED,
  updated_at: new Date(CREATED),
};

const RAW_KEY = {
  id: 'key-1',
  application_id: APPLICATION,
  name: 'server',
  prefix: 'jk_abc',
  scopes: ['places:read'],
  allowed_cidrs: null,
  status: 'active',
  last_used_at: null,
  created_by: ACTOR,
  created_at: CREATED,
  revoked_at: CREATED,
};

const RAW_CLIENT = {
  id: 'client-row',
  application_id: APPLICATION,
  name: 'oauth',
  client_id: 'cid',
  secret_hash: 'hash',
  scopes: 'not-an-array',
  status: 'revoked',
  created_by: null,
  created_at: CREATED,
  revoked_at: null,
};

const RAW_MONTH = {
  application_id: APPLICATION,
  month: '2026-08',
  api_plan_id: PLAN,
  included_calls: '1000',
  calls: '1500',
  overage_calls: '500',
  overage_amount_minor: '250',
  currency: 'USD',
  fee_schedule_id: null,
  status: 'closed',
  computed_at: CREATED,
  closed_at: CREATED,
};

describe('PublicApiStore — plans', () => {
  it('maps a plan: bigint text to numbers, a missing fields column to {}', async () => {
    const h = harness(() => [RAW_PLAN, { ...RAW_PLAN, fields_json: null, description: 'x' }]);
    const plans = await h.store.listPlans();
    expect(plans[0]).toMatchObject({
      id: PLAN,
      includedCallsPerMonth: 1000,
      rateLimitPerMinute: 60,
      priceMinor: 2500,
      description: null,
      fields: { places: ['name'] },
    });
    expect(plans[0]?.createdAt.toISOString()).toBe(CREATED);
    expect(plans[0]?.updatedAt.toISOString()).toBe(CREATED);
    expect(plans[1]).toMatchObject({ fields: {}, description: 'x' });
    // No status filter is a null parameter, not an absent one.
    expect(h.calls[0]?.params).toEqual([null]);

    await h.store.listPlans('retired');
    expect(h.calls[1]?.params).toEqual(['retired']);
  });

  it('finds, locks and reads by slug — null when nothing matches', async () => {
    const found = harness(() => [RAW_PLAN]);
    expect((await found.store.findPlan(PLAN))?.slug).toBe('base');
    expect((await found.store.findPlan(PLAN, found.manager))?.slug).toBe('base');
    expect((await found.store.findPlanBySlug('base'))?.id).toBe(PLAN);
    expect((await found.store.lockPlan(PLAN, found.manager))?.id).toBe(PLAN);
    expect(found.calls[3]?.sql).toContain('FOR UPDATE');

    const empty = harness(() => []);
    expect(await empty.store.findPlan(PLAN)).toBeNull();
    expect(await empty.store.findPlanBySlug('x')).toBeNull();
    expect(await empty.store.lockPlan(PLAN, empty.manager)).toBeNull();
  });

  it('writes a plan with its scopes as an array and its fields as JSON', async () => {
    const h = harness(() => [RAW_PLAN]);
    const input = {
      slug: 'base',
      name: 'Base',
      description: null,
      includedCallsPerMonth: 1000,
      rateLimitPerMinute: 60,
      scopes: ['places:read'],
      fields: { places: ['name'] },
      priceMinor: 2500,
      currency: 'USD',
    } as Parameters<PublicApiStore['insertPlan']>[0];
    const inserted = await h.store.insertPlan(input, ACTOR, h.manager);
    expect(inserted.id).toBe(PLAN);
    expect(h.calls[0]?.params[6]).toBe(JSON.stringify({ places: ['name'] }));
    expect(h.calls[0]?.params[9]).toBe(ACTOR);

    await h.store.updatePlan(PLAN, input, ACTOR, h.manager);
    expect(h.calls[1]?.params[0]).toBe(PLAN);
    expect(h.calls[1]?.params[10]).toBe(ACTOR);

    const retired = await h.store.setPlanStatus(PLAN, 'retired', ACTOR, h.manager);
    expect(retired.id).toBe(PLAN);
    expect(h.calls[2]?.params).toEqual([PLAN, 'retired', ACTOR]);
  });
});

describe('PublicApiStore — applications', () => {
  it('maps an application, keeping null actors and parsing the suspension', async () => {
    const h = harness(() => [RAW_APPLICATION]);
    const [application] = await h.store.applicationsOf(businessOwner(BUSINESS));
    expect(application).toMatchObject({
      id: APPLICATION,
      businessId: BUSINESS,
      description: 'nightly',
      status: 'suspended',
      suspendedReason: 'abuse',
      createdBy: null,
    });
    expect(application?.suspendedAt?.toISOString()).toBe(CREATED);
    expect(h.calls[0]?.params).toEqual([BUSINESS, null]);
  });

  it('pages the admin list and reads the total — zero when the count row is missing', async () => {
    const h = harness((sql) => (sql.includes('count(*)') ? [{ total: '7' }] : [RAW_APPLICATION]));
    const page = await h.store.adminApplications({ limit: 10, offset: 20 });
    expect(page.total).toBe(7);
    expect(page.items).toHaveLength(1);
    const list = h.calls.find((call) => call.sql.includes('LIMIT'));
    expect(list?.params).toEqual([null, null, null, 10, 20]);

    const filtered = harness((sql) => (sql.includes('count(*)') ? [] : []));
    const none = await filtered.store.adminApplications({
      businessId: BUSINESS,
      status: 'active',
      limit: 5,
      offset: 0,
    });
    expect(none).toEqual({ items: [], total: 0 });
    expect(filtered.calls[0]?.params.slice(0, 2)).toEqual([BUSINESS, 'active']);
  });

  it('finds, locks and counts — null or zero when absent', async () => {
    const h = harness((sql) => (sql.includes('count(*)') ? [{ total: '3' }] : [RAW_APPLICATION]));
    expect((await h.store.findApplication(APPLICATION))?.id).toBe(APPLICATION);
    expect((await h.store.findApplication(APPLICATION, h.manager))?.id).toBe(APPLICATION);
    expect((await h.store.lockApplication(APPLICATION, h.manager))?.id).toBe(APPLICATION);
    expect(await h.store.countApplications(businessOwner(BUSINESS), h.manager)).toBe(3);

    const empty = harness(() => []);
    expect(await empty.store.findApplication(APPLICATION)).toBeNull();
    expect(await empty.store.lockApplication(APPLICATION, empty.manager)).toBeNull();
    expect(await empty.store.countApplications(businessOwner(BUSINESS), empty.manager)).toBe(0);
  });

  it('inserts, updates and sets status — a null suspension reinstates', async () => {
    const h = harness(() => [RAW_APPLICATION]);
    await h.store.insertApplication(
      {
        owner: businessOwner(BUSINESS),
        apiPlanId: PLAN,
        name: 'CRM',
        description: null,
        apiVersion: '1',
        createdBy: ACTOR,
      },
      h.manager,
    );
    expect(h.calls[0]?.params).toEqual([BUSINESS, null, PLAN, 'CRM', null, '1', ACTOR]);

    await h.store.updateApplication(
      APPLICATION,
      { apiPlanId: PLAN, name: 'CRM 2', description: 'd', apiVersion: '2' },
      h.manager,
    );
    expect(h.calls[1]?.params).toEqual([APPLICATION, PLAN, 'CRM 2', 'd', '2']);

    await h.store.setApplicationStatus(APPLICATION, null, h.manager);
    expect(h.calls[2]?.params).toEqual([APPLICATION, null, null]);

    const at = new Date(CREATED);
    await h.store.setApplicationStatus(APPLICATION, { reason: 'abuse', at }, h.manager);
    expect(h.calls[3]?.params).toEqual([APPLICATION, 'abuse', at]);
  });
});

describe('PublicApiStore — credentials', () => {
  it('maps keys: a null CIDR list is empty, a revoked instant is kept', async () => {
    const h = harness(() => [RAW_KEY]);
    const [key] = await h.store.keysOf(APPLICATION);
    expect(key).toMatchObject({
      id: 'key-1',
      prefix: 'jk_abc',
      allowedCidrs: [],
      lastUsedAt: null,
      createdBy: ACTOR,
    });
    expect(key?.revokedAt?.toISOString()).toBe(CREATED);
  });

  it('maps OAuth clients: scopes that are not an array read as none', async () => {
    const h = harness(() => [RAW_CLIENT]);
    const [client] = await h.store.clientsOf(APPLICATION);
    expect(client).toMatchObject({
      clientId: 'cid',
      secretHash: 'hash',
      scopes: [],
      status: 'revoked',
      createdBy: null,
      revokedAt: null,
    });
  });

  it('counts live credentials, zero when nothing comes back', async () => {
    const h = harness(() => [{ total: '2' }]);
    expect(await h.store.countLiveCredentials(APPLICATION, h.manager)).toBe(2);
    const empty = harness(() => []);
    expect(await empty.store.countLiveCredentials(APPLICATION, empty.manager)).toBe(0);
  });

  it('inserts a key and a client, copying the scope and CIDR lists', async () => {
    const h = harness((sql) => (sql.includes('api_keys') ? [RAW_KEY] : [RAW_CLIENT]));
    const scopes = ['places:read'] as const;
    const key = await h.store.insertKey(
      {
        applicationId: APPLICATION,
        name: 'server',
        keyHash: 'h',
        prefix: 'jk_abc',
        scopes,
        allowedCidrs: ['10.0.0.0/8'],
        createdBy: ACTOR,
      },
      h.manager,
    );
    expect(key.id).toBe('key-1');
    expect(h.calls[0]?.params[4]).toEqual(['places:read']);
    expect(h.calls[0]?.params[5]).toEqual(['10.0.0.0/8']);

    const client = await h.store.insertClient(
      {
        applicationId: APPLICATION,
        name: 'oauth',
        clientId: 'cid',
        secretHash: 'hash',
        scopes,
        createdBy: ACTOR,
      },
      h.manager,
    );
    expect(client.clientId).toBe('cid');
  });

  it('finds a key or a client — null when absent', async () => {
    const h = harness((sql) => (sql.includes('api_keys') ? [RAW_KEY] : [RAW_CLIENT]));
    expect((await h.store.findKey('key-1'))?.id).toBe('key-1');
    expect((await h.store.findKey('key-1', h.manager))?.id).toBe('key-1');
    expect((await h.store.findClient('client-row'))?.id).toBe('client-row');
    expect((await h.store.findClient('client-row', h.manager))?.id).toBe('client-row');
    const empty = harness(() => []);
    expect(await empty.store.findKey('x')).toBeNull();
    expect(await empty.store.findClient('x')).toBeNull();
  });

  it('revokes once: true when a row changed, false when it was already revoked', async () => {
    const at = new Date(CREATED);
    const h = harness(() => [{ id: 'key-1' }]);
    expect(await h.store.revoke('api_keys', 'key-1', ACTOR, at, h.manager)).toBe(true);
    expect(h.calls[0]?.sql).toContain('UPDATE api_keys');
    expect(h.calls[0]?.params).toEqual(['key-1', at, ACTOR]);

    const none = harness(() => []);
    expect(await none.store.revoke('api_oauth_clients', 'c', ACTOR, at, none.manager)).toBe(false);
    expect(none.calls[0]?.sql).toContain('UPDATE api_oauth_clients');
  });

  it('joins a credential with its aliased application and its plan JSON', async () => {
    const aliased = Object.fromEntries(
      Object.entries(RAW_APPLICATION).map(([column, value]) => [`app_${column}`, value]),
    );
    const h = harness((sql) =>
      sql.includes('FROM api_keys k')
        ? [{ ...RAW_KEY, ...aliased, plan_json: RAW_PLAN }]
        : [{ ...RAW_CLIENT, ...aliased, plan_json: RAW_PLAN }],
    );
    const key = await h.store.keyByHash('hash');
    expect(key?.credential.id).toBe('key-1');
    expect(key?.application).toMatchObject({ id: APPLICATION, businessId: BUSINESS });
    expect(key?.plan).toMatchObject({ id: PLAN, priceMinor: 2500 });

    expect((await h.store.clientByClientId('cid'))?.credential.clientId).toBe('cid');
    expect((await h.store.clientById('client-row'))?.application.status).toBe('suspended');

    const empty = harness(() => []);
    expect(await empty.store.keyByHash('x')).toBeNull();
    expect(await empty.store.clientByClientId('x')).toBeNull();
    expect(await empty.store.clientById('x')).toBeNull();
  });

  it('touches a key with its interval bound', async () => {
    const h = harness();
    const at = new Date(CREATED);
    const before = new Date('2026-09-01T09:55:00.000Z');
    await h.store.touchKey('key-1', at, before);
    expect(h.calls[0]?.params).toEqual(['key-1', at, before]);
  });

  it('takes an advisory lock on a scope', async () => {
    const h = harness();
    await h.store.lockScope('api-app:1', h.manager);
    expect(h.calls[0]?.params).toEqual(['api-app:1']);
  });

  it('runs a transaction on the data source', async () => {
    const h = harness(() => [RAW_PLAN]);
    const plan = await h.store.transaction((manager) => h.store.lockPlan(PLAN, manager));
    expect(plan?.id).toBe(PLAN);
  });
});

describe('PublicApiStore — usage', () => {
  it('writes nothing for an empty flush, and columns for a full one', async () => {
    const h = harness();
    await h.store.upsertDaily([]);
    expect(h.calls).toHaveLength(0);

    await h.store.upsertDaily([
      { applicationId: APPLICATION, day: '2026-09-01', resource: 'places', calls: 4 },
      { applicationId: APPLICATION, day: '2026-09-02', resource: 'events', calls: 2 },
    ]);
    expect(h.calls[0]?.params).toEqual([
      [APPLICATION, APPLICATION],
      ['2026-09-01', '2026-09-02'],
      ['places', 'events'],
      [4, 2],
    ]);
  });

  it('reads daily rows, a Date day becoming its ISO date', async () => {
    const h = harness(() => [
      {
        application_id: APPLICATION,
        day: new Date('2026-09-01T00:00:00.000Z'),
        resource: 'places',
        calls: '4',
      },
      { application_id: APPLICATION, day: '2026-09-02T00:00:00', resource: 'events', calls: 2 },
    ]);
    const rows = await h.store.dailyBetween(APPLICATION, '2026-09-01', '2026-10-01');
    expect(rows).toEqual([
      { applicationId: APPLICATION, day: '2026-09-01', resource: 'places', calls: 4 },
      { applicationId: APPLICATION, day: '2026-09-02', resource: 'events', calls: 2 },
    ]);
  });

  it('lists the rollup population and open months', async () => {
    const h = harness((sql) =>
      sql.includes('UNION') ? [{ id: 'a' }, { id: 'b' }] : [{ month: '2026-07' }],
    );
    expect(await h.store.applicationsToRoll('2026-09', '2026-09-01', '2026-10-01')).toEqual([
      'a',
      'b',
    ]);
    expect(await h.store.openMonthsBefore('2026-09')).toEqual(['2026-07']);
  });

  it('locks a month and maps it; null when there is none', async () => {
    const h = harness(() => [RAW_MONTH]);
    const month = await h.store.lockMonth(APPLICATION, '2026-08', h.manager);
    expect(month).toMatchObject({
      calls: 1500,
      overageCalls: 500,
      overageAmountMinor: 250,
      feeScheduleId: null,
      status: 'closed',
    });
    expect(month?.closedAt?.toISOString()).toBe(CREATED);
    const empty = harness(() => []);
    expect(await empty.store.lockMonth(APPLICATION, '2026-08', empty.manager)).toBeNull();
  });

  it('writes a month with every figure, and reads recent months', async () => {
    const h = harness(() => [{ ...RAW_MONTH, fee_schedule_id: 'fee-1', closed_at: null }]);
    const computedAt = new Date(CREATED);
    await h.store.writeMonth(
      {
        applicationId: APPLICATION,
        month: '2026-09',
        apiPlanId: PLAN,
        includedCalls: 1000,
        calls: 10,
        overageCalls: 0,
        overageAmountMinor: 0,
        currency: 'USD',
        feeScheduleId: null,
        status: 'open',
        computedAt,
      },
      h.manager,
    );
    expect(h.calls[0]?.params).toEqual([
      APPLICATION,
      '2026-09',
      PLAN,
      1000,
      10,
      0,
      0,
      'USD',
      null,
      'open',
      computedAt,
    ]);
    const months = await h.store.monthsOf(APPLICATION, 12);
    expect(months[0]).toMatchObject({ feeScheduleId: 'fee-1', closedAt: null });
    expect(h.calls[1]?.params).toEqual([APPLICATION, 12]);
  });
});

describe('PublicApiStore — data rights', () => {
  it('reads the rows naming a person as the actor', async () => {
    const h = harness((sql) =>
      sql.includes('api_applications')
        ? [RAW_APPLICATION]
        : sql.includes('api_keys')
          ? [RAW_KEY]
          : [RAW_CLIENT],
    );
    const rows = await h.store.actorRowsOf(ACTOR);
    expect(rows.applications).toHaveLength(1);
    expect(rows.keys[0]?.id).toBe('key-1');
    expect(rows.clients[0]?.clientId).toBe('cid');
  });

  it('detaches the person in one transaction, summing every table’s count', async () => {
    let n = 0;
    const h = harness(() => {
      n += 1;
      // One statement answers nothing at all — its count reads as zero.
      return n === 3 ? [] : [{ n: String(n) }];
    });
    const detached = await h.store.detachActor(ACTOR);
    // Six statements: applications, plans, and two per credential table.
    expect(h.calls).toHaveLength(6);
    expect(detached).toBe(1 + 2 + 4 + 5 + 6);
    expect(h.calls.every((call) => call.params[0] === ACTOR)).toBe(true);
  });
});
