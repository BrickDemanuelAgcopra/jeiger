import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AdInvoiceSplitSchema,
  addMonths,
  adInvoiceSplit,
  apportionByWeight,
  cohortLtv,
  linearForecast,
  monthsBetween,
  perHead,
  summariseAdRevenue,
  unitEconomics,
  type PayerMonthSales,
} from '../src/index.js';

const sum = (rows: readonly { amount: number }[]) => rows.reduce((acc, row) => acc + row.amount, 0);

describe('apportionByWeight', () => {
  it('splits exactly, remainders to the largest fractions', () => {
    expect(apportionByWeight(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(apportionByWeight(10, [3, 7])).toEqual([3, 7]);
    expect(apportionByWeight(0, [5, 5])).toEqual([0, 0]);
    expect(apportionByWeight(7, [0, 0])).toEqual([7, 0]);
  });

  it('always sums to the total and never goes negative', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.array(fc.integer({ min: 0, max: 1_000_000_000_000 }), { minLength: 1, maxLength: 12 }),
        (total, weights) => {
          const parts = apportionByWeight(total, weights);
          expect(parts.reduce((acc, part) => acc + part, 0)).toBe(total);
          expect(parts.every((part) => part >= 0 && Number.isInteger(part))).toBe(true);
        },
      ),
    );
  });

  it('refuses a fractional amount or weight', () => {
    expect(() => apportionByWeight(1.5, [1])).toThrow(RangeError);
    expect(() => apportionByWeight(1, [0.5])).toThrow(RangeError);
  });
});

describe('the advertising invoice split (q512, q786)', () => {
  it('splits one charge by bid model and by market, each list summing to the charge', () => {
    const split = adInvoiceSplit(1_001, [
      { bidModel: 'cpc', market: 'GB', spendMillis: 600_000 },
      { bidModel: 'cpm', market: 'GB', spendMillis: 200_300 },
      { bidModel: 'cpm', market: null, spendMillis: 200_700 },
    ]);
    expect(AdInvoiceSplitSchema.parse(split)).toEqual(split);
    expect(split.lines).toEqual([
      { line: 'cpc', amount: 600 },
      { line: 'cpm', amount: 401 },
    ]);
    expect(split.markets).toEqual([
      { market: 'GB', amount: 800 },
      { market: null, amount: 201 },
    ]);
  });

  it('sums paid invoices per currency, an old invoice counted unsplit', () => {
    const one = adInvoiceSplit(100, [
      { bidModel: 'cpc', market: 'GB', spendMillis: 50_000 },
      { bidModel: 'cpm', market: 'DE', spendMillis: 50_000 },
    ]);
    expect(
      summariseAdRevenue([
        { currency: 'EUR', amount: 100, split: one },
        { currency: 'EUR', amount: 40, split: null },
        { currency: 'EUR', amount: 60, split: { lines: 'garbled' } },
      ]),
    ).toEqual([
      {
        currency: 'EUR',
        invoiced: 200,
        lines: [
          { line: 'cpc', amount: 50 },
          { line: 'cpm', amount: 50 },
        ],
        markets: [
          { market: 'DE', amount: 50 },
          { market: 'GB', amount: 50 },
        ],
        unsplit: 100,
      },
    ]);
  });

  it('sums to the invoice for any spend', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.array(
          fc.record({
            bidModel: fc.constantFrom('cpc' as const, 'cpm' as const),
            market: fc.constantFrom('GB', 'DE', null),
            spendMillis: fc.integer({ min: 0, max: 10_000_000 }),
          }),
          { minLength: 1, maxLength: 10 },
        ),
        (amount, parts) => {
          const split = adInvoiceSplit(amount, parts);
          expect(sum(split.lines)).toBe(amount);
          expect(sum(split.markets)).toBe(amount);
        },
      ),
    );
  });
});

/**
 * The fixture ledger, as payer-months:
 *
 * - Ann pays 1000 in July and 1000 in August (GBP), net 100 each;
 * - Ben pays 500 in July (GBP), net 50, and nothing after;
 * - Cat pays 300 in August (GBP), net 30 — the August cohort;
 * - Dan pays 2000 in August in USD, net 200.
 */
const LEDGER: PayerMonthSales[] = [
  { payerId: 'ann', currency: 'GBP', month: '2026-07', gross: 1_000, net: 100 },
  { payerId: 'ann', currency: 'GBP', month: '2026-08', gross: 1_000, net: 100 },
  { payerId: 'ben', currency: 'GBP', month: '2026-07', gross: 500, net: 50 },
  { payerId: 'cat', currency: 'GBP', month: '2026-08', gross: 300, net: 30 },
  { payerId: 'dan', currency: 'USD', month: '2026-08', gross: 2_000, net: 200 },
];

describe('ARPU and ARPPU', () => {
  it('divides each currency by the active and the paying accounts', () => {
    const august = unitEconomics(
      LEDGER.filter((sale) => sale.month === '2026-08'),
      10,
    );
    expect(august.payingAccounts).toBe(3);
    expect(august.currencies).toEqual([
      {
        currency: 'GBP',
        gross: 1_300,
        net: 130,
        payingAccounts: 2,
        arpu: { gross: 130, net: 13 },
        arppu: { gross: 650, net: 65 },
      },
      {
        currency: 'USD',
        gross: 2_000,
        net: 200,
        payingAccounts: 1,
        arpu: { gross: 200, net: 20 },
        arppu: { gross: 2_000, net: 200 },
      },
    ]);
  });

  it('is blank, never zero, when nobody could be counted', () => {
    const unknown = unitEconomics(LEDGER, null);
    expect(
      unknown.currencies.every((row) => row.arpu.gross === null && row.arpu.net === null),
    ).toBe(true);
    expect(perHead(100, 0)).toBeNull();
    expect(unitEconomics([], 5)).toEqual({ payingAccounts: 0, currencies: [] });
  });
});

describe('cohort LTV', () => {
  it('accumulates revenue per acquired payer, the lapsed still counted', () => {
    const cohorts = cohortLtv(LEDGER, {
      fromCohort: '2026-07',
      toCohort: '2026-08',
      asOf: '2026-09',
    });
    expect(cohorts).toEqual([
      {
        cohort: '2026-07',
        currency: 'GBP',
        size: 2,
        // Month 0: (1000 + 500) / 2; month 1: + Ann's 1000; month 2: nothing more.
        months: [
          { offset: 0, gross: 750, net: 75 },
          { offset: 1, gross: 1_250, net: 125 },
          { offset: 2, gross: 1_250, net: 125 },
        ],
      },
      {
        cohort: '2026-08',
        currency: 'GBP',
        size: 1,
        months: [
          { offset: 0, gross: 300, net: 30 },
          { offset: 1, gross: 300, net: 30 },
        ],
      },
      {
        cohort: '2026-08',
        currency: 'USD',
        size: 1,
        months: [
          { offset: 0, gross: 2_000, net: 200 },
          { offset: 1, gross: 2_000, net: 200 },
        ],
      },
    ]);
  });

  it('places a payer by their first sale in all the history, not in the reported range', () => {
    // Ann is July's; asked only for August's cohorts, she is not in them.
    const august = cohortLtv(LEDGER, {
      fromCohort: '2026-08',
      toCohort: '2026-08',
      asOf: '2026-08',
    });
    expect(august.map((row) => `${row.cohort}:${row.currency}:${row.size}`)).toEqual([
      '2026-08:GBP:1',
      '2026-08:USD:1',
    ]);
  });

  it('is monotone: cumulative LTV never falls month to month', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            payerId: fc.constantFrom('a', 'b', 'c', 'd'),
            currency: fc.constantFrom('GBP', 'USD'),
            month: fc.constantFrom('2026-01', '2026-02', '2026-03', '2026-04'),
            gross: fc.integer({ min: 0, max: 10_000 }),
            net: fc.integer({ min: 0, max: 1_000 }),
          }),
          { maxLength: 30 },
        ),
        (sales) => {
          for (const cohort of cohortLtv(sales, {
            fromCohort: '2026-01',
            toCohort: '2026-04',
            asOf: '2026-04',
          })) {
            for (let index = 1; index < cohort.months.length; index += 1) {
              expect(cohort.months[index]!.gross).toBeGreaterThanOrEqual(
                cohort.months[index - 1]!.gross,
              );
            }
          }
        },
      ),
    );
  });

  it('counts months across a year boundary', () => {
    expect(monthsBetween('2025-11', '2026-02')).toBe(3);
    expect(addMonths('2025-11', 3)).toBe('2026-02');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
  });
});

describe('the linear-trend forecast', () => {
  it('extends a straight line exactly', () => {
    expect(linearForecast([100, 200, 300], 2)).toEqual({ projection: [400, 500], slope: 100 });
  });

  it('never projects below zero', () => {
    expect(linearForecast([300, 200, 100], 3)?.projection).toEqual([0, 0, 0]);
  });

  it('draws nothing through fewer than three months', () => {
    expect(linearForecast([100, 200], 3)).toBeNull();
    expect(linearForecast([100, 200, 300], 0)).toBeNull();
  });
});
