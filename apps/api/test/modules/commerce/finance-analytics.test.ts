/**
 * `FinanceAnalyticsService` (TASK-092h · `MON-5`; ADR-127): ARPU/ARPPU, cohort
 * LTV and the revenue forecast over payer-month sales.
 *
 * The arithmetic is `@jeiger/contracts`', so these assert what the service
 * itself decides: the window it reads, the numbers it hands the pure
 * functions (text sums as numbers), a zero month drawn for a currency with
 * sales elsewhere, and an ARPU denominator that is `null` — never a guess —
 * when active accounts cannot be counted.
 */

import { describe, expect, it, vi } from 'vitest';
import { cohortLtv, linearForecast, unitEconomics } from '@jeiger/contracts';

import { FinanceAnalyticsService } from '../../../src/modules/commerce/finance/finance-analytics.service.js';

const rows = [
  { payer_id: 'p1', currency: 'GBP', month: '2026-07', gross: '1000', net: '100' },
  { payer_id: 'p2', currency: 'GBP', month: '2026-08', gross: '500', net: '50' },
  { payer_id: 'p1', currency: 'USD', month: '2026-08', gross: '300', net: '30' },
];

function build(answer: unknown[] = rows, active?: { accountsBetween: () => Promise<number> }) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const dataSource = {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      return answer;
    }),
  };
  return {
    service: new FinanceAnalyticsService(dataSource as never, active as never),
    queries,
  };
}

const sales = rows.map((row) => ({
  payerId: row.payer_id,
  currency: row.currency,
  month: row.month,
  gross: Number(row.gross),
  net: Number(row.net),
}));

describe('unitEconomics', () => {
  it('reads sales in the window and divides by the active accounts it was told', async () => {
    const accountsBetween = vi.fn(async () => 40);
    const { service, queries } = build(rows, { accountsBetween });
    const from = new Date('2026-07-01T00:00:00.000Z');
    const to = new Date('2026-09-01T00:00:00.000Z');

    const report = await service.unitEconomics({
      from,
      to,
      now: new Date('2026-09-10T00:00:00.000Z'),
    });

    const expected = unitEconomics(sales, 40);
    expect(report).toEqual({
      from: from.toISOString(),
      to: to.toISOString(),
      activeAccounts: 40,
      payingAccounts: expected.payingAccounts,
      currencies: expected.currencies,
    });
    expect(queries[0]?.params).toEqual([from, to]);
    expect(accountsBetween).toHaveBeenCalledWith('2026-07-01', '2026-08-31', '2026-09-10');
  });

  it('leaves ARPU blank without the counter, for an empty window, or when it cannot answer', async () => {
    const from = new Date('2026-07-01T00:00:00.000Z');
    const to = new Date('2026-08-01T00:00:00.000Z');

    expect((await build().service.unitEconomics({ from, to })).activeAccounts).toBeNull();

    const counted = vi.fn(async () => 5);
    expect(
      (await build(rows, { accountsBetween: counted }).service.unitEconomics({ from, to: from }))
        .activeAccounts,
    ).toBeNull();
    expect(counted).not.toHaveBeenCalled();

    for (const failure of [new Error('redis down'), 'redis string']) {
      const failing = build(rows, {
        accountsBetween: async () => {
          throw failure;
        },
      });
      // oxlint-disable-next-line no-await-in-loop -- independent services
      expect((await failing.service.unitEconomics({ from, to })).activeAccounts).toBeNull();
    }
  });
});

describe('cohorts', () => {
  it('reads the whole history up to the month after asOf and hands it to cohortLtv', async () => {
    const { service, queries } = build();
    const range = { fromCohort: '2026-07', toCohort: '2026-08', asOf: '2026-08' };

    const report = await service.cohorts(range);

    expect(queries[0]?.params).toEqual([new Date('2026-09-01T00:00:00.000Z')]);
    expect(report).toEqual({ from: '2026-07', to: '2026-08', cohorts: cohortLtv(sales, range) });
  });
});

describe('forecast', () => {
  it('draws each currency over complete months, zero where a month had no sales', async () => {
    const { service, queries } = build([
      { currency: 'USD', month: '2026-08', net: '30' },
      { currency: 'GBP', month: '2026-06', net: '100' },
      { currency: 'GBP', month: '2026-08', net: '300' },
    ]);

    const report = await service.forecast({
      months: 3,
      horizon: 2,
      now: new Date('2026-09-15T00:00:00.000Z'),
    });

    expect(queries[0]?.params).toEqual([
      new Date('2026-06-01T00:00:00.000Z'),
      new Date('2026-09-01T00:00:00.000Z'),
    ]);
    expect(report.method).toBe('linear_trend');
    expect(report.asOf).toBe('2026-09');
    expect(report.currencies.map((line) => line.currency)).toEqual(['GBP', 'USD']);
    const gbp = report.currencies[0];
    expect(gbp?.history).toEqual([
      { month: '2026-06', net: 100 },
      { month: '2026-07', net: 0 },
      { month: '2026-08', net: 300 },
    ]);
    const line = linearForecast([100, 0, 300], 2);
    expect(gbp?.slope).toBe(line?.slope ?? null);
    expect(gbp?.projection).toEqual(
      line?.projection.map((net, index) => ({
        month: ['2026-09', '2026-10'][index],
        net,
      })) ?? null,
    );
  });

  it('answers no lines when there were no sales, and no projection where the trend cannot be drawn', async () => {
    const empty = await build([]).service.forecast({ months: 3, horizon: 1 });
    expect(empty.currencies).toEqual([]);

    const single = await build([{ currency: 'EUR', month: '2026-08', net: '5' }]).service.forecast({
      months: 1,
      horizon: 1,
      now: new Date('2026-09-15T00:00:00.000Z'),
    });
    const expected = linearForecast([5], 1);
    expect(single.currencies[0]?.slope).toBe(expected?.slope ?? null);
    expect(single.currencies[0]?.projection === null).toBe(expected === null);
  });
});
