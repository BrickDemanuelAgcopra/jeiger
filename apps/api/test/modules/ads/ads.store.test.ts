/**
 * `AdsStore` — what it asks the database and how it maps the answer.
 *
 * The statements run against PostgreSQL in `ads.integration.test.ts`; this
 * file holds the branches a database cannot choose between: the optional
 * manager, the empty-input short cuts, the review queue's oldest-first order,
 * a sub-unit invoice left unbilled, and the raw price rows that must not pass
 * through TypeORM's identity map (q681).
 */

import { describe, expect, it } from 'vitest';
import type { EntityManager } from 'typeorm';

import { AdsStore } from '../../../src/modules/ads/ads.store.js';
import type { AdCampaignRow } from '../../../src/modules/ads/entities/ads.entities.js';

interface Call {
  readonly method: string;
  readonly args: readonly unknown[];
}

type Responder = (method: string, args: readonly unknown[]) => unknown;

/**
 * A data source whose repositories, query builders and raw queries record
 * every call and answer through one `respond` function.
 */
function harness(respond: Responder = () => undefined) {
  const calls: Call[] = [];
  const record = (method: string, args: readonly unknown[]) => {
    calls.push({ method, args });
    return respond(method, args);
  };

  const builder = (): unknown =>
    new Proxy(
      {},
      {
        get: (_target, property: string) => {
          if (['getOne', 'getMany', 'getCount', 'getRawMany', 'execute'].includes(property)) {
            return async (...args: unknown[]) => record(`qb.${property}`, args);
          }
          return (...args: unknown[]) => {
            calls.push({ method: `qb.${property}`, args });
            return proxy;
          };
        },
      },
    );
  const proxy = builder();

  const repository = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === 'createQueryBuilder') return () => proxy;
        return async (...args: unknown[]) => record(`repo.${property}`, args);
      },
    },
  );

  const manager = {
    getRepository: () => repository,
    query: async (...args: unknown[]) => record('query', args),
  };
  const dataSource = {
    manager,
    getRepository: () => repository,
    query: async (...args: unknown[]) => record('ds.query', args),
    transaction: async <T>(work: (m: EntityManager) => Promise<T>) => work(manager as never),
  };
  const store = new AdsStore(dataSource as never);
  return { store, calls, manager: manager as never };
}

const ID = '11111111-1111-4111-8111-111111111111';

describe('AdsStore advertisers', () => {
  it('reads with or without a manager, and locks', async () => {
    const { store, calls, manager } = harness(() => null);
    await store.findAdvertiser(ID);
    await store.findAdvertiser(ID, manager);
    await store.lockAdvertiser(manager, ID);
    expect(calls.filter((c) => c.method === 'repo.findOneBy')).toHaveLength(2);
    expect(calls.some((c) => c.method === 'qb.setLock' && c.args[0] === 'pessimistic_write')).toBe(
      true,
    );
  });

  it('upserts, ensures and sets status', async () => {
    const { store, calls, manager } = harness((method) =>
      method === 'repo.findOneByOrFail' ? { businessId: ID } : undefined,
    );
    expect(await store.upsertAdvertiser(manager, ID, null)).toEqual({ businessId: ID });
    await store.ensureAdvertiser(manager, ID);
    await store.setAdvertiserStatus(manager, ID, 'past_due');
    const queries = calls.filter((c) => c.method === 'query');
    expect(queries.map((c) => c.args[1])).toEqual([[ID, null], [ID]]);
    const update = calls.find((c) => c.method === 'repo.update');
    expect(update?.args[1]).toMatchObject({ status: 'past_due' });
  });

  it('filters advertisers by status only when asked', async () => {
    const { store, calls } = harness((method) =>
      method === 'repo.findAndCount' ? [[{ businessId: ID }], 1] : undefined,
    );
    expect(await store.listAdvertisers({ limit: 5, offset: 0 })).toEqual({
      rows: [{ businessId: ID }],
      total: 1,
    });
    await store.listAdvertisers({ status: 'active', limit: 5, offset: 10 });
    const [first, second] = calls.filter((c) => c.method === 'repo.findAndCount');
    expect(first?.args[0]).not.toHaveProperty('where');
    expect(second?.args[0]).toMatchObject({ where: { status: 'active' }, take: 5, skip: 10 });
  });

  it('finds advertisers billed by a person and detaches them', async () => {
    const { store, calls } = harness((method) =>
      method === 'repo.update' ? { affected: 3 } : method === 'repo.findBy' ? [] : undefined,
    );
    await store.advertisersBilledBy(ID);
    expect(await store.detachBillingUser(ID)).toBe(3);
    expect(calls.filter((c) => c.method === 'repo.update')).toHaveLength(3);
  });

  it('counts a detach with no affected figure as zero', async () => {
    const { store } = harness((method) => (method === 'repo.update' ? {} : undefined));
    expect(await store.detachBillingUser(ID)).toBe(0);
  });

  it('answers advertiser standing as a map, and skips an empty list', async () => {
    const { store, calls } = harness((method) =>
      method === 'repo.findBy' ? [{ businessId: ID, status: 'active' }] : undefined,
    );
    expect((await store.advertisersOfStatus([])).size).toBe(0);
    expect(calls).toHaveLength(0);
    expect((await store.advertisersOfStatus([ID])).get(ID)).toMatchObject({ status: 'active' });
  });
});

describe('AdsStore campaigns', () => {
  it('inserts a campaign with its first log row', async () => {
    const { store, calls, manager } = harness((method) => {
      if (method === 'repo.insert') return { identifiers: [{ id: ID }] };
      if (method === 'repo.findOneByOrFail') return { id: ID };
      return undefined;
    });
    const row = await store.insertCampaign(
      manager,
      { status: 'draft' } as Parameters<AdsStore['insertCampaign']>[1],
      { type: 'advertiser', id: ID },
    );
    expect(row).toEqual({ id: ID });
    const log = calls.filter((c) => c.method === 'repo.insert')[1];
    expect(log?.args[0]).toMatchObject({ campaignId: ID, fromStatus: null, toStatus: 'draft' });
  });

  it('reads, locks and lists campaigns', async () => {
    const { store, calls, manager } = harness(() => []);
    await store.findCampaign(ID);
    await store.findCampaign(ID, manager);
    await store.lockCampaign(manager, ID);
    await store.lockCampaignByPayment(manager, 'tx');
    await store.campaignsOf(ID);
    await store.campaignsOfOrganizer(ID);
    await store.campaignsOfOrganizer(ID, 5);
    await store.transitionsOf(ID);
    await store.servingCampaigns(new Date());
    expect(calls.filter((c) => c.method === 'repo.find').map((c) => c.args[0])).toEqual(
      expect.arrayContaining([expect.objectContaining({ take: 5 })]),
    );
  });

  it('counts live boosts through either the manager or the data source', async () => {
    const { store, manager } = harness((method) => (method === 'qb.getCount' ? 2 : undefined));
    expect(await store.liveBoostCount(ID)).toBe(2);
    expect(await store.liveBoostCount(ID, manager)).toBe(2);
  });

  it('cancels then detaches an organizer’s boosts', async () => {
    let executions = 0;
    const { store } = harness((method) => {
      if (method !== 'qb.execute') return undefined;
      executions += 1;
      return executions === 1 ? { affected: 2 } : {};
    });
    expect(await store.cancelAndDetachOrganizer(ID)).toEqual({ cancelled: 2, detached: 0 });
  });

  it('answers promoted subjects, and nothing for no subjects', async () => {
    const { store, calls } = harness((method) =>
      method === 'qb.getRawMany' ? [{ id: ID }] : undefined,
    );
    expect(await store.promotedSubjectIds('event', [], new Date())).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await store.promotedSubjectIds('event', [ID], new Date())).toEqual([ID]);
  });

  it('lists the review queue oldest first and everything else newest first', async () => {
    const { store, calls } = harness((method) =>
      method === 'repo.findAndCount' ? [[], 0] : undefined,
    );
    await store.listCampaigns({ status: 'in_review', limit: 10, offset: 0 });
    await store.listCampaigns({ kind: 'auction', businessId: ID, limit: 10, offset: 0 });
    const [queue, all] = calls.filter((c) => c.method === 'repo.findAndCount');
    expect(queue?.args[0]).toMatchObject({
      where: { status: 'in_review' },
      order: { createdAt: 'ASC' },
    });
    expect(all?.args[0]).toMatchObject({
      where: { kind: 'auction', businessId: ID },
      order: { createdAt: 'DESC' },
    });
  });

  it('patches only defined fields and skips an empty patch', async () => {
    const { store, calls, manager } = harness();
    await store.patchCampaign(manager, ID, { name: undefined });
    expect(calls).toHaveLength(0);
    await store.patchCampaign(manager, ID, { name: 'N', body: undefined });
    const changes = calls[0]?.args[1] as Record<string, unknown>;
    expect(changes).toHaveProperty('name', 'N');
    expect(changes).not.toHaveProperty('body');
  });

  it('writes a transition with its log row, truncating a long note', async () => {
    const { store, calls, manager } = harness();
    const campaign = { id: ID, status: 'active' } as AdCampaignRow;
    await store.transition(manager, campaign, 'paused', { type: 'advertiser', id: ID }, null);
    await store.transition(
      manager,
      campaign,
      'suspended',
      { type: 'admin', id: ID },
      'x'.repeat(600),
      { statusNote: 'n', body: undefined },
    );
    const logs = calls.filter((c) => c.method === 'repo.insert').map((c) => c.args[0]);
    expect(logs[0]).toMatchObject({ fromStatus: 'active', toStatus: 'paused', note: null });
    expect((logs[1] as { note: string }).note).toHaveLength(500);
    const update = calls.filter((c) => c.method === 'repo.update')[1]?.args[1];
    expect(update).toMatchObject({ statusNote: 'n', status: 'suspended' });
    expect(update).not.toHaveProperty('body');
  });

  it('answers the ids due to complete', async () => {
    const { store } = harness((method) =>
      method === 'qb.getRawMany' ? [{ id: 'a' }, { id: 'b' }] : undefined,
    );
    expect(await store.dueToComplete(new Date(), 10)).toEqual(['a', 'b']);
  });
});

describe('AdsStore packages', () => {
  const pkg = { id: ID, code: 'boost', kind: 'event_boost' };

  it('reads prices as raw rows and keeps both a global and a country price', async () => {
    const { store, calls } = harness((method) => {
      if (method === 'repo.find') return [pkg, { ...pkg, id: 'other' }];
      if (method === 'query') {
        return [
          { package_id: ID, country: null, currency: 'GBP', amount_minor: '100' },
          { package_id: ID, country: 'FR', currency: 'EUR', amount_minor: '120' },
        ];
      }
      return undefined;
    });
    const listed = await store.listPackages(true);
    expect(listed[0]?.prices).toEqual([
      { packageId: ID, country: null, currency: 'GBP', amountMinor: '100' },
      { packageId: ID, country: 'FR', currency: 'EUR', amountMinor: '120' },
    ]);
    expect(listed[1]?.prices).toEqual([]);
    expect(calls[0]?.args[0]).toMatchObject({ where: { active: true } });
    await store.listPackages(false);
    expect(calls.filter((c) => c.method === 'repo.find')[1]?.args[0]).not.toHaveProperty('where');
  });

  it('answers no packages without asking for prices', async () => {
    const { store, calls } = harness((method) => (method === 'repo.find' ? [] : undefined));
    expect(await store.listPackages(false)).toEqual([]);
    expect(calls.some((c) => c.method === 'query')).toBe(false);
  });

  it('finds one package, through a manager or not, or null', async () => {
    let found: unknown = null;
    const { store, manager } = harness((method) => {
      if (method === 'repo.findOneBy') return found;
      if (method === 'query') return [];
      return undefined;
    });
    expect(await store.findPackage(ID)).toBeNull();
    found = pkg;
    expect(await store.findPackage(ID, manager)).toEqual({ row: pkg, prices: [] });
  });

  it('inserts a new package or replaces an existing one’s prices', async () => {
    const { store, calls, manager } = harness((method) =>
      method === 'repo.insert' ? { identifiers: [{ id: ID }] } : undefined,
    );
    const write = {
      code: 'boost',
      kind: 'event_boost' as const,
      name: 'Boost',
      durationDays: 7,
      active: true,
      prices: [{ country: null, currency: 'GBP' as const, amountMinor: 100 }],
    };
    expect(await store.savePackage(manager, null, write, ID)).toBe(ID);
    expect(calls.find((c) => c.method === 'repo.insert')?.args[0]).toMatchObject({
      description: null,
    });
    calls.length = 0;
    expect(
      await store.savePackage(manager, 'existing', { ...write, description: 'Seven days' }, ID),
    ).toBe('existing');
    expect(calls.map((c) => c.method)).toEqual(['repo.update', 'query', 'query']);
  });
});

describe('AdsStore statistics and invoices', () => {
  it('upserts each stat row', async () => {
    const { store, calls } = harness();
    await store.upsertStats([
      {
        campaignId: ID,
        day: '2026-05-01',
        placement: 'search',
        impressions: 1,
        clicks: 2,
        invalidClicks: 0,
        spendMillis: 3,
        leads: 0,
        conversions: 0,
      },
    ]);
    expect(calls[0]?.args[1]).toEqual([ID, '2026-05-01', 'search', 1, 2, 0, 3, 0, 0]);
  });

  it('reads performance as numbers, and nothing for no campaigns', async () => {
    const { store, calls } = harness(() => [{ campaign_id: ID, impressions: '10', clicks: '2' }]);
    expect((await store.performanceSince([], '2026-05-01')).size).toBe(0);
    expect(calls).toHaveLength(0);
    expect((await store.performanceSince([ID], '2026-05-01')).get(ID)).toEqual({
      impressions: 10,
      clicks: 2,
    });
    await store.statsBetween(ID, '2026-05-01', '2026-05-07');
  });

  it('lists advertisers with unbilled spend and paid invoices', async () => {
    const { store } = harness((method, args) => {
      const sql = String(args[0]);
      if (sql.includes('DISTINCT c.business_id')) return [{ business_id: ID }];
      return [{ currency: 'GBP', amount: '500', split_json: { lines: [] } }];
    });
    expect(await store.advertisersWithUnbilled(new Date(), 10)).toEqual([ID]);
    expect(await store.paidInvoicesBetween(new Date(0), new Date())).toEqual([
      { currency: 'GBP', amount: 500, split: { lines: [] } },
    ]);
  });

  /** TASK-318 · the credit balance the invoice run reads; the other queries are each test's own. */
  let creditBalance = '0';

  it('bills each currency worth a charge, splits it, and skips one under a minor unit', async () => {
    creditBalance = '0';
    const { store, calls, manager } = harness((method, args) => {
      if (method === 'repo.insert') return { identifiers: [{ id: 'inv-1' }] };
      if (method === 'repo.findOneByOrFail') return { id: 'inv-1' };
      if (method !== 'query') return undefined;
      const sql = String(args[0]);
      if (sql.includes('FROM ad_credits')) return [{ balance: creditBalance }];
      if (sql.includes('GROUP BY c.currency')) {
        return [
          {
            currency: 'GBP',
            period_start: '2026-05-01',
            period_end: '2026-05-02',
            spend_millis: '2500',
          },
          {
            currency: 'EUR',
            period_start: '2026-05-01',
            period_end: '2026-05-01',
            spend_millis: '400',
          },
        ];
      }
      if (sql.includes('GROUP BY c.bid_model')) {
        return [
          { bid_model: 'cpc', region: 'GB', spend_millis: '2000' },
          { bid_model: 'cpm', region: null, spend_millis: '500' },
        ];
      }
      // TASK-106k · no email send groups and no syndicated days here.
      if (sql.includes('FROM email_ad_sends') || sql.includes('FROM ad_syndication_daily')) {
        return [];
      }
      return undefined;
    });
    const invoices = await store.invoiceUnbilled(manager, ID, null, new Date());
    expect(invoices).toEqual([{ id: 'inv-1' }]);
    const inserted = calls.find((c) => c.method === 'repo.insert')?.args[0];
    expect(inserted).toMatchObject({
      currency: 'GBP',
      amountMinor: '2',
      spendMillis: '2500',
      creditMinor: '0',
      status: 'pending',
    });
    const split = calls.find((c) => String(c.args[0]).includes('split_json'))?.args[1] as unknown[];
    expect(split[0]).toBe('inv-1');
    expect(JSON.parse(String(split[1]))).toBeTruthy();
    // No credit held: nothing is written to the ledger, though the balance was read under its lock.
    expect(calls.some((c) => String(c.args[0]).includes('pg_advisory_xact_lock'))).toBe(true);
    expect(calls.some((c) => String(c.args[0]).includes('INSERT INTO ad_credits'))).toBe(false);
  });

  it('takes a held credit off the auction spend, and settles an invoice it covers (TASK-318)', async () => {
    const run = async (balance: string) => {
      const { store, calls, manager } = harness((method, args) => {
        if (method === 'repo.insert') return { identifiers: [{ id: 'inv-1' }] };
        if (method === 'repo.findOneByOrFail') return { id: 'inv-1' };
        if (method !== 'query') return undefined;
        const sql = String(args[0]);
        if (sql.includes('FROM ad_credits')) return [{ balance }];
        if (sql.includes('GROUP BY c.currency')) {
          return [
            {
              currency: 'GBP',
              period_start: '2026-05-01',
              period_end: '2026-05-01',
              spend_millis: '9000',
            },
          ];
        }
        if (sql.includes('GROUP BY c.bid_model')) {
          return [{ bid_model: 'cpc', region: 'GB', spend_millis: '9000' }];
        }
        if (sql.includes('FROM email_ad_sends') || sql.includes('FROM ad_syndication_daily')) {
          return [];
        }
        return undefined;
      });
      await store.invoiceUnbilled(manager, ID, null, new Date('2026-05-02T12:00:00Z'));
      return {
        inserted: calls.find((c) => c.method === 'repo.insert')?.args[0],
        applied: calls.find((c) => String(c.args[0]).includes('INSERT INTO ad_credits'))?.args[1],
      };
    };

    const partly = await run('4');
    expect(partly.inserted).toMatchObject({
      amountMinor: '5',
      creditMinor: '4',
      status: 'pending',
    });
    expect(partly.applied).toEqual([ID, 'GBP', '4', 'inv-1']);

    const fully = await run('500');
    expect(fully.inserted).toMatchObject({ amountMinor: '0', creditMinor: '9', status: 'paid' });
    expect(fully.applied).toEqual([ID, 'GBP', '9', 'inv-1']);
  });

  it('finds, locks, patches, lists and counts invoices', async () => {
    const { store, calls, manager } = harness((method) =>
      method === 'repo.countBy' ? 4 : undefined,
    );
    await store.findInvoice(ID);
    await store.findInvoice(ID, manager);
    await store.lockInvoice(manager, ID);
    await store.patchInvoice(manager, ID, { status: 'paid' });
    await store.invoicesOf(ID);
    await store.invoicesOf(ID, 3);
    expect(await store.countInvoices(manager, ID, ['pending', 'failed'])).toBe(4);
    expect(calls.filter((c) => c.method === 'repo.find')[1]?.args[0]).toMatchObject({ take: 3 });
  });

  it('runs work in a transaction', async () => {
    const { store } = harness();
    expect(await store.transaction(async () => 7)).toBe(7);
  });
});
