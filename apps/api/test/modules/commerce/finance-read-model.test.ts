/**
 * The finance console's read model (`MON-5`, feature map §28, §39).
 *
 * Four of its seven answers are SQL and are asserted against real PostgreSQL in
 * `commerce.integration.test.ts`. The three that are **arithmetic** were reached
 * by nothing, and arithmetic on money is where a marketplace misreports itself:
 *
 * 1. **MRR is normalised to a month, and `lifetime` contributes nothing.** Mixing
 *    cadences without normalising makes a January of annual renewals look like a
 *    twelve-fold month; counting a lifetime sale as recurring inflates the figure
 *    permanently. The weekly figure is `× 52 / 12` rather than `× 4`, because the
 *    4× convention understates weekly plans by 8%.
 * 2. **Reconciliation counts four things an operator has to act on**, each zero on
 *    a healthy deployment, and each one a different question: a ledger invariant
 *    broken, a charge stuck pending, a succeeded charge with no provider
 *    reference, a dispute with no ledger row.
 * 3. **`gross` and `net` are different numbers and both are always returned.**
 *    Reporting one as the other is the commonest way a marketplace overstates its
 *    revenue, so the projection never produces a single "revenue" figure, and a
 *    refund appears as `refunded` rather than reducing `gross` — the question
 *    "how much did we transact in March" has one answer that does not move.
 *
 * The query builder is faked rather than run: what is under test is the
 * projection and the aggregation, and the SQL itself is covered where it can
 * actually be wrong, which is against a database.
 */

import { describe, expect, it, vi } from 'vitest';

import { FinanceReadModelService } from '../../../src/modules/commerce/finance/finance-read-model.service.js';

/** A chainable query-builder stub that answers one row set. */
const builder = (answers: { raw?: unknown; rawOne?: unknown; many?: unknown[] }): unknown => {
  const self: Record<string, unknown> = {};
  for (const method of [
    'select',
    'addSelect',
    'where',
    'andWhere',
    'groupBy',
    'addGroupBy',
    'orderBy',
    'from',
    'limit',
  ]) {
    self[method] = () => self;
  }
  self['getRawMany'] = async () => answers.raw ?? [];
  self['getRawOne'] = async () => answers.rawOne;
  self['getMany'] = async () => answers.many ?? [];
  return self;
};

const serviceWith = (parts: {
  transactionBuilder?: unknown;
  managerBuilder?: unknown;
  rows?: unknown[];
  invoices?: Record<string, unknown>;
  subscriptions?: Record<string, unknown>;
  webhooks?: Record<string, unknown>;
  pricing?: Record<string, unknown>;
}): FinanceReadModelService =>
  new FinanceReadModelService(
    {
      createQueryBuilder: () =>
        parts.transactionBuilder ?? builder({ raw: parts.rows ?? [], many: parts.rows ?? [] }),
      manager: { createQueryBuilder: () => parts.managerBuilder ?? builder({ rawOne: undefined }) },
    } as never,
    { totals: async () => ({ tax: 0, credits: 0 }), ...parts.invoices } as never,
    {
      countDueForRetry: async () => 0,
      listLive: async () => [],
      ...parts.subscriptions,
    } as never,
    {
      list: async () => [],
      fraudAlerts: async () => [],
      countFailed: async () => 0,
      ...parts.webhooks,
    } as never,
    { priceFor: async () => null, ...parts.pricing } as never,
  );

const WINDOW = {
  from: new Date('2026-03-01T00:00:00.000Z'),
  to: new Date('2026-04-01T00:00:00.000Z'),
};

describe('revenue by dimension', () => {
  it('narrows every bigint column and never collapses gross and net', async () => {
    const service = serviceWith({
      rows: [
        {
          key: 'subscription',
          currency: 'GBP',
          gross: '120000',
          net: '6000',
          refunded: '800',
          chargedBack: '0',
          tax: '24000',
          count: 150,
        },
      ],
    });

    expect(await service.revenue('stream', WINDOW)).toEqual([
      {
        key: 'subscription',
        currency: 'GBP',
        gross: 120_000,
        net: 6_000,
        refunded: 800,
        chargedBack: 0,
        tax: 24_000,
        count: 150,
      },
    ]);
  });

  it('reports zero rather than null for a bucket with nothing in a column', async () => {
    // `minorUnits(null)` is `null`, and a dashboard rendering `null` as a dash
    // would read as "unknown" where the answer is "nothing".
    const service = serviceWith({
      rows: [
        {
          key: 'unattributed',
          currency: 'EUR',
          gross: null,
          net: null,
          refunded: null,
          chargedBack: null,
          tax: null,
          count: 0,
        },
      ],
    });

    expect((await service.revenue('region', WINDOW))[0]).toMatchObject({
      gross: 0,
      net: 0,
      refunded: 0,
      chargedBack: 0,
      tax: 0,
    });
  });

  it('groups by a column from the closed map, never one from the request', async () => {
    // The dimension is an enum and the column comes from `DIMENSION_COLUMN`, so
    // there is nothing interpolated from a caller.
    const grouped: unknown[] = [];
    const recording = builder({ raw: [] }) as Record<string, unknown>;
    recording['groupBy'] = (column: unknown) => {
      grouped.push(column);
      return recording;
    };

    const service = serviceWith({ transactionBuilder: recording });

    for (const dimension of ['stream', 'region', 'plan', 'surface', 'type'] as const) {
      /* oxlint-disable-next-line no-await-in-loop -- sequential on purpose:
       the assertion below is on the order of the recorded calls. */
      await service.revenue(dimension, WINDOW);
    }

    expect(grouped).toEqual(['t.stream', 't.region', 't.plan_id', 't.surface', 't.type']);
  });

  it('answers an empty list for a window with no transactions', async () => {
    expect(await serviceWith({ rows: [] }).revenue('stream', WINDOW)).toEqual([]);
  });
});

describe('failures and retries', () => {
  it('reports the count, the amount and the outstanding retries', async () => {
    const service = serviceWith({
      transactionBuilder: builder({ rawOne: { failed: 4, amount: '3200' } }),
      subscriptions: { countDueForRetry: async () => 7 },
    });

    expect(await service.failures(WINDOW)).toEqual({
      failed: 4,
      failedAmount: 3_200,
      // A count, not the length of a capped page: a limit would silently cap
      // "how many recoveries are outstanding".
      retriesScheduled: 7,
    });
  });

  it('reports zeros for a window with no failures at all', async () => {
    const service = serviceWith({ transactionBuilder: builder({ rawOne: undefined }) });

    expect(await service.failures(WINDOW)).toMatchObject({ failed: 0, failedAmount: 0 });
  });
});

const live = (planIds: readonly string[]): Record<string, unknown> => ({
  // TASK-092f · the database defaults: one unit, not free.
  listLive: async () => planIds.map((planId) => ({ planId, quantity: 1, freeGrant: null })),
});

const prices = (
  byPlan: Readonly<Record<string, { amount: number; currency: string; interval: string }>>,
): Record<string, unknown> => ({
  priceFor: async (planId: string) => {
    const price = byPlan[planId];
    return price === undefined ? null : { ...price, planId };
  },
});

describe('MRR and ARR', () => {
  it('normalises a monthly plan to itself', async () => {
    const service = serviceWith({
      subscriptions: live(['p_month', 'p_month']),
      pricing: prices({ p_month: { amount: 800, currency: 'GBP', interval: 'monthly' } }),
    });

    expect(await service.recurringRevenue()).toEqual([
      { currency: 'GBP', mrr: 1_600, arr: 19_200, subscriptions: 2 },
    ]);
  });

  it('normalises an annual plan by twelve, not by one', async () => {
    // Otherwise a January of annual renewals looks like a twelve-fold month.
    const service = serviceWith({
      subscriptions: live(['p_year']),
      pricing: prices({ p_year: { amount: 9_600, currency: 'GBP', interval: 'annual' } }),
    });

    expect(await service.recurringRevenue()).toEqual([
      { currency: 'GBP', mrr: 800, arr: 9_600, subscriptions: 1 },
    ]);
  });

  it('normalises a weekly plan by 52 ÷ 12, not by 4', async () => {
    // A month is not four weeks; the 4× convention understates weekly plans by
    // 8%, which compounds into a materially wrong MRR.
    const service = serviceWith({
      subscriptions: live(['p_week']),
      pricing: prices({ p_week: { amount: 300, currency: 'GBP', interval: 'weekly' } }),
    });

    // 300 × 52 ÷ 12 = 1300, where 300 × 4 would be 1200.
    expect((await service.recurringRevenue())[0]).toMatchObject({ mrr: 1_300 });
  });

  it('counts a lifetime plan as nothing, because it is not recurring revenue', async () => {
    // It appears in `gross` on the day it happens, like any other one-off.
    const service = serviceWith({
      subscriptions: live(['p_life', 'p_month']),
      pricing: prices({
        p_life: { amount: 29_900, currency: 'GBP', interval: 'lifetime' },
        p_month: { amount: 800, currency: 'GBP', interval: 'monthly' },
      }),
    });

    expect(await service.recurringRevenue()).toEqual([
      { currency: 'GBP', mrr: 800, arr: 9_600, subscriptions: 1 },
    ]);
  });

  it('skips a subscription whose plan is no longer sellable', async () => {
    // `priceFor` answers null for a retired or draft plan, and a grandfathered
    // subscriber on one cannot contribute a price nobody can state.
    const service = serviceWith({
      subscriptions: live(['p_retired']),
      pricing: prices({}),
    });

    expect(await service.recurringRevenue()).toEqual([]);
  });

  it('keeps currencies apart rather than adding them', async () => {
    const service = serviceWith({
      subscriptions: live(['p_gbp', 'p_eur', 'p_eur']),
      pricing: prices({
        p_gbp: { amount: 800, currency: 'GBP', interval: 'monthly' },
        p_eur: { amount: 900, currency: 'EUR', interval: 'monthly' },
      }),
    });

    expect(await service.recurringRevenue()).toEqual([
      { currency: 'GBP', mrr: 800, arr: 9_600, subscriptions: 1 },
      { currency: 'EUR', mrr: 1_800, arr: 21_600, subscriptions: 2 },
    ]);
  });

  it('answers an empty list with no live subscriptions', async () => {
    expect(await serviceWith({}).recurringRevenue()).toEqual([]);
  });

  it('rounds rather than truncating, so a rate is never short by a unit', async () => {
    const service = serviceWith({
      subscriptions: live(['p_year']),
      pricing: prices({ p_year: { amount: 10_000, currency: 'GBP', interval: 'annual' } }),
    });

    // 10000 / 12 = 833.33…, and a floor would report 833.
    expect((await service.recurringRevenue())[0]).toMatchObject({ mrr: 833 });
  });
});

describe('pass-throughs', () => {
  it('asks the invoice store for taxes and credits over the window', async () => {
    const asked: unknown[][] = [];
    const service = serviceWith({
      invoices: {
        totals: async (...args: unknown[]) => {
          asked.push(args);
          return { tax: 1_200, credits: 300 };
        },
      },
    });

    expect(await service.taxAndCredits(WINDOW)).toEqual({ tax: 1_200, credits: 300 });
    expect(asked[0]).toEqual([WINDOW.from, WINDOW.to]);
  });

  it('lists webhooks with and without a status filter, at a default limit', async () => {
    const asked: unknown[] = [];
    const service = serviceWith({
      webhooks: {
        list: async (args: unknown) => {
          asked.push(args);
          return [];
        },
      },
    });

    await service.webhookLog();
    await service.webhookLog('failed');
    await service.webhookLog('failed', 10);

    expect(asked[0]).toEqual({ limit: 200 });
    expect(asked[1]).toEqual({ status: 'failed', limit: 200 });
    expect(asked[2]).toEqual({ status: 'failed', limit: 10 });
  });

  it('asks for fraud alerts by event prefix, at a default limit', async () => {
    const asked: unknown[][] = [];
    const service = serviceWith({
      webhooks: {
        fraudAlerts: async (...args: unknown[]) => {
          asked.push(args);
          return [];
        },
      },
    });

    await service.fraudAlerts();
    await service.fraudAlerts(5);

    expect((asked[0]?.[0] as string[] | undefined)?.length).toBeGreaterThan(0);
    expect(asked[0]?.[1]).toBe(100);
    expect(asked[1]?.[1]).toBe(5);
  });
});

const ledgerRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'tx_1',
  parentTransactionId: null,
  type: 'charge',
  amount: '1000',
  feeAmount: '50',
  taxAmount: '0',
  refundedAmount: '0',
  currency: 'GBP',
  status: 'succeeded',
  provider: 'stripe',
  providerRef: 'pi_1',
  surface: 'consumer',
  stream: 'subscription',
  region: null,
  planId: null,
  userId: null,
  businessId: null,
  eventId: null,
  metadata: {},
  createdAt: new Date('2026-03-10T00:00:00.000Z'),
  updatedAt: new Date('2026-03-10T00:00:00.000Z'),
  ...over,
});

describe('reconciliation', () => {
  it('reports every counter as zero for a healthy window', async () => {
    const service = serviceWith({
      rows: [ledgerRow()],
      managerBuilder: builder({ rawOne: { count: 0 } }),
    });

    expect(await service.reconcile(WINDOW)).toEqual({
      windowStart: '2026-03-01T00:00:00.000Z',
      windowEnd: '2026-04-01T00:00:00.000Z',
      violations: 0,
      stuckPending: 0,
      missingProviderRef: 0,
      orphanDisputes: 0,
      failedWebhooks: 0,
    });
  });

  it('counts a charge that has been pending longer than the threshold', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse('2026-03-10T02:00:00.000Z'));
      const service = serviceWith({
        rows: [ledgerRow({ status: 'pending', providerRef: null })],
        managerBuilder: builder({ rawOne: { count: 0 } }),
      });

      // Created at 00:00, so two hours old: stuck at a 60-minute threshold and
      // not at a 180-minute one.
      expect((await service.reconcile(WINDOW)).stuckPending).toBe(1);
      expect((await service.reconcile(WINDOW, 180)).stuckPending).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a succeeded external charge with no provider reference', async () => {
    // It cannot be refunded or reconciled against the processor, which is the
    // thing an operator has to act on.
    const service = serviceWith({
      rows: [ledgerRow({ providerRef: null })],
      managerBuilder: builder({ rawOne: { count: 0 } }),
    });

    expect((await service.reconcile(WINDOW)).missingProviderRef).toBe(1);
  });

  it('does not count an internal movement with no provider reference', async () => {
    // A coin grant or a settlement transfer has no processor by design.
    const service = serviceWith({
      rows: [ledgerRow({ provider: 'internal', providerRef: null })],
      managerBuilder: builder({ rawOne: { count: 0 } }),
    });

    expect((await service.reconcile(WINDOW)).missingProviderRef).toBe(0);
  });

  it('counts a parent whose children break a ledger invariant', async () => {
    // A refund larger than the charge is the invariant `ledgerViolations`
    // exists to find, and the reconciliation is where somebody sees it.
    const service = serviceWith({
      rows: [
        ledgerRow({ id: 'tx_parent', refundedAmount: '0' }),
        ledgerRow({
          id: 'tx_child',
          parentTransactionId: 'tx_parent',
          type: 'refund',
          amount: '5000',
        }),
      ],
      managerBuilder: builder({ rawOne: { count: 0 } }),
    });

    expect((await service.reconcile(WINDOW)).violations).toBeGreaterThan(0);
  });

  it('reports the orphan dispute count and a missing one as zero', async () => {
    const withOrphans = serviceWith({
      rows: [],
      managerBuilder: builder({ rawOne: { count: 3 } }),
    });
    expect((await withOrphans.reconcile(WINDOW)).orphanDisputes).toBe(3);

    const noRow = serviceWith({ rows: [], managerBuilder: builder({ rawOne: undefined }) });
    expect((await noRow.reconcile(WINDOW)).orphanDisputes).toBe(0);
  });

  it('reports the failed-webhook count from the log store', async () => {
    const service = serviceWith({
      rows: [],
      managerBuilder: builder({ rawOne: { count: 0 } }),
      webhooks: { countFailed: async () => 9 },
    });

    expect((await service.reconcile(WINDOW)).failedWebhooks).toBe(9);
  });
});
