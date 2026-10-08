/**
 * SDK billing (TASK-107d · `MON-4`; ADR-173). Property-tested:
 *
 * - the months a licence owes are distinct, ascending, ended, inside its
 *   billable span (activation and term, cut short by an end), cover every
 *   ended month of that span, and only grow as time passes;
 * - a licence invoice is the `sdk_licence` row applied to the month's calls —
 *   a flat fee, a price per call, a monthly minimum, a volume ladder — and no
 *   row prices nothing;
 * - a rev-share is never negative and never more than the gross, whatever the
 *   row says, and is exactly the row's answer when that is below the gross;
 * - a bill is `nothing_due` exactly when it owes nothing.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CONFIG_KEYS,
  FEE_STREAMS,
  FEE_STREAM_CATALOGUE,
  SDK_GATEWAY_REFUSALS,
  SDK_INVOICE_STATUSES,
  SDK_REJECTIONS,
  STREAM_PAYER_AUDIENCES,
  SALE_TRANSACTION_TYPES,
  SdkInvoiceSchema,
  SdkLicenceSchema,
  SdkRevShareDeclarationSchema,
  TRANSACTION_TYPES,
  applyFee,
  sdkBillingMonths,
  sdkInvoicePayable,
  sdkInvoiceSettled,
  sdkLicenceFeeOf,
  sdkLicenceInvoiceTermsOf,
  sdkMonthBounds,
  sdkMonthOf,
  sdkNextMonth,
  sdkRevShareOf,
  sdkRevShareTermsOf,
  type FeeScheduleRow,
  type SdkBillableTerm,
} from '../src/index.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 1);
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

type PricingRow = Pick<FeeScheduleRow, 'feeType' | 'value' | 'tiers' | 'min' | 'max'>;

const fixed = (value: number): PricingRow => ({
  feeType: 'fixed',
  value,
  tiers: null,
  min: null,
  max: null,
});

/** Every month from `first` to `last`, both included. */
function monthsBetween(first: string, last: string): string[] {
  const months: string[] = [];
  for (let month = first; month <= last; month = sdkNextMonth(month)) months.push(month);
  return months;
}

const termArbitrary = fc
  .record({
    startOffset: fc.integer({ min: 0, max: 900 }),
    length: fc.option(fc.integer({ min: 0, max: 900 }), { nil: null }),
    activationOffset: fc.option(fc.integer({ min: -100, max: 900 }), { nil: null }),
    endOffset: fc.option(fc.integer({ min: 0, max: 1200 }), { nil: null }),
    nowOffset: fc.integer({ min: 0, max: 1500 }),
  })
  .map(({ startOffset, length, activationOffset, endOffset, nowOffset }) => {
    const startsAt = T0 + startOffset * DAY;
    const activatedAt =
      activationOffset === null ? null : new Date(startsAt + activationOffset * DAY);
    const endedAt =
      activatedAt === null || endOffset === null
        ? null
        : new Date(activatedAt.getTime() + endOffset * DAY + 3_600_000);
    const term: SdkBillableTerm = {
      startsOn: dayOf(startsAt),
      endsOn: length === null ? null : dayOf(startsAt + length * DAY),
      activatedAt,
      endedAt,
    };
    return { term, now: new Date(T0 + nowOffset * DAY + 12 * 3_600_000) };
  });

/** The span the property states independently: first and last billable day, or null. */
function spanOf(term: SdkBillableTerm): { first: string; last: string | null } | null {
  if (term.activatedAt === null) return null;
  const activatedOn = term.activatedAt.toISOString().slice(0, 10);
  const first = term.startsOn > activatedOn ? term.startsOn : activatedOn;
  const ends = [term.endsOn, term.endedAt?.toISOString().slice(0, 10) ?? null].filter(
    (day): day is string => day !== null,
  );
  const last = ends.length === 0 ? null : ends.toSorted()[0]!;
  if (last !== null && last < first) return null;
  return { first, last };
}

describe('sdkBillingMonths (q1193)', () => {
  it('owes every ended month of the billable span, and nothing else', () => {
    fc.assert(
      fc.property(termArbitrary, ({ term, now }) => {
        const months = sdkBillingMonths(term, now);
        const span = spanOf(term);
        const current = sdkMonthOf(now);
        if (span === null) {
          expect(months).toEqual([]);
          return;
        }
        const lastMonth = span.last === null ? null : span.last.slice(0, 7);
        const expected = monthsBetween(span.first.slice(0, 7), current).filter(
          (month) => month < current && (lastMonth === null || month <= lastMonth),
        );
        expect(months).toEqual(expected);
        // Distinct, ascending, ended.
        expect(new Set(months).size).toBe(months.length);
        expect(months.toSorted()).toEqual(months);
        for (const month of months) {
          expect(sdkMonthBounds(month).until.getTime()).toBeLessThanOrEqual(now.getTime());
        }
      }),
      { numRuns: 2_000 },
    );
  });

  it('only grows as time passes', () => {
    fc.assert(
      fc.property(termArbitrary, fc.integer({ min: 0, max: 400 }), ({ term, now }, later) => {
        const before = sdkBillingMonths(term, now);
        const after = sdkBillingMonths(term, new Date(now.getTime() + later * DAY));
        expect(after.slice(0, before.length)).toEqual(before);
      }),
      { numRuns: 1_000 },
    );
  });

  it('owes nothing for a licence never activated, nor for the month in progress', () => {
    const term: SdkBillableTerm = {
      startsOn: '2026-01-10',
      endsOn: null,
      activatedAt: null,
      endedAt: null,
    };
    expect(sdkBillingMonths(term, new Date('2026-12-01T00:00:00Z'))).toEqual([]);
    const active = { ...term, activatedAt: new Date('2026-02-20T10:00:00Z') };
    expect(sdkBillingMonths(active, new Date('2026-02-28T23:59:59Z'))).toEqual([]);
    expect(sdkBillingMonths(active, new Date('2026-03-01T00:00:00Z'))).toEqual(['2026-02']);
    // A month the term touches for a day is owed whole (nothing is prorated).
    const ended = { ...active, endedAt: new Date('2026-04-01T08:00:00Z') };
    expect(sdkBillingMonths(ended, new Date('2026-09-01T00:00:00Z'))).toEqual([
      '2026-02',
      '2026-03',
      '2026-04',
    ]);
  });

  it('counts months across a year', () => {
    expect(sdkNextMonth('2026-12')).toBe('2027-01');
    expect(sdkMonthBounds('2026-12')).toEqual({
      from: new Date('2026-12-01T00:00:00.000Z'),
      until: new Date('2027-01-01T00:00:00.000Z'),
    });
  });
});

describe('the invoice arithmetic (q1193)', () => {
  const rowArbitrary: fc.Arbitrary<PricingRow> = fc.oneof(
    fc.integer({ min: 0, max: 1_000_000 }).map(fixed),
    fc.record({
      feeType: fc.constant('pct' as const),
      value: fc.integer({ min: 0, max: 50_000 }),
      tiers: fc.constant(null),
      min: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
      max: fc.constant(null),
    }),
  );

  it('is the row applied to the month’s calls, and nothing without a row', () => {
    fc.assert(
      fc.property(rowArbitrary, fc.integer({ min: 0, max: 50_000_000 }), (row, calls) => {
        expect(sdkLicenceFeeOf(row, calls)).toEqual(applyFee(row, calls));
        expect(sdkLicenceFeeOf(null, calls).feeAmount).toBe(0);
        const terms = sdkLicenceInvoiceTermsOf(row, calls);
        expect(terms.amountMinor).toBe(applyFee(row, calls).feeAmount);
        expect(terms.status === 'nothing_due').toBe(terms.amountMinor === 0);
      }),
      { numRuns: 2_000 },
    );
  });

  it('reads a flat fee, a price per call, a monthly minimum and a ladder', () => {
    expect(sdkLicenceInvoiceTermsOf(fixed(50_000), 0)).toEqual({
      amountMinor: 50_000,
      status: 'pending',
    });
    // 2 000 bps on a call count: 0.2 minor units a call, $2 per thousand (q749's reading).
    const perCall: PricingRow = { feeType: 'pct', value: 2_000, tiers: null, min: null, max: null };
    expect(sdkLicenceInvoiceTermsOf(perCall, 10_000).amountMinor).toBe(2_000);
    expect(sdkLicenceInvoiceTermsOf({ ...perCall, min: 9_900 }, 10).amountMinor).toBe(9_900);
    const ladder: PricingRow = {
      feeType: 'tiered',
      value: null,
      tiers: [
        { upTo: 1_000, bps: 0, fixed: 0 },
        { upTo: null, bps: 10_000, fixed: 0 },
      ],
      min: null,
      max: null,
    };
    expect(sdkLicenceInvoiceTermsOf(ladder, 1_000)).toEqual({
      amountMinor: 0,
      status: 'nothing_due',
    });
    expect(sdkLicenceInvoiceTermsOf(ladder, 1_250).amountMinor).toBe(250);
    expect(sdkLicenceInvoiceTermsOf(null, 1_000_000)).toEqual({
      amountMinor: 0,
      status: 'nothing_due',
    });
  });
});

describe('the rev-share arithmetic (q1194)', () => {
  it('is never negative and never more than the gross', () => {
    const rowArbitrary: fc.Arbitrary<PricingRow> = fc.record({
      feeType: fc.constantFrom('pct' as const, 'fixed' as const),
      value: fc.integer({ min: 0, max: 1_000_000 }),
      tiers: fc.constant(null),
      min: fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: null }),
      max: fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: null }),
    });
    fc.assert(
      fc.property(rowArbitrary, fc.integer({ min: 0, max: 1_000_000_000 }), (row, gross) => {
        const share = sdkRevShareOf(row, gross);
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(gross);
        const applied = applyFee(row, gross).feeAmount;
        expect(share).toBe(Math.min(applied, gross));
        const terms = sdkRevShareTermsOf(row, gross);
        expect(terms.amountMinor).toBe(share);
        expect(terms.status === 'nothing_due').toBe(share === 0);
        expect(sdkRevShareOf(null, gross)).toBe(0);
      }),
      { numRuns: 2_000 },
    );
  });

  it('caps a floor or a flat fee at the gross', () => {
    const tenPercent: PricingRow = {
      feeType: 'pct',
      value: 1_000,
      tiers: null,
      min: 5_000,
      max: null,
    };
    expect(sdkRevShareOf(tenPercent, 1_000_000)).toBe(100_000);
    expect(sdkRevShareOf(tenPercent, 2_000)).toBe(2_000);
    expect(sdkRevShareOf(fixed(9_999), 0)).toBe(0);
  });
});

describe('catalogues and the wire', () => {
  it('files both streams under MON-4, paid by the business, and the ledger type as a sale', () => {
    for (const stream of ['sdk_licence', 'sdk_rev_share'] as const) {
      expect(FEE_STREAMS).toContain(stream);
      expect(FEE_STREAM_CATALOGUE[stream]).toEqual({ wave: 'later', named: 'SDK licensing' });
      expect(STREAM_PAYER_AUDIENCES[stream]).toEqual(['business']);
    }
    expect(TRANSACTION_TYPES).toContain('sdk_licence');
    expect(SALE_TRANSACTION_TYPES).toContain('sdk_licence');
  });

  it('ships the billing run’s schedule, the 402 refusal and the billing rejections', () => {
    const key = CONFIG_KEYS.find((definition) => definition.key === 'sdk.billing_cron') as
      { default?: unknown } | undefined;
    expect(key?.default).toBe('25 * * * *');
    expect(SDK_GATEWAY_REFUSALS.indexOf('past_due')).toBe(
      SDK_GATEWAY_REFUSALS.indexOf('licence_not_in_force') + 1,
    );
    for (const reason of ['not_payable', 'already_declared', 'month_not_billable'] as const) {
      expect(SDK_REJECTIONS).toContain(reason);
    }
  });

  it('pays only a failed bill by hand, and settles paid and nothing-due ones', () => {
    for (const status of SDK_INVOICE_STATUSES) {
      expect(sdkInvoicePayable(status)).toBe(status === 'failed');
      expect(sdkInvoiceSettled(status)).toBe(status === 'paid' || status === 'nothing_due');
    }
  });

  it('refuses a statement for a month that is not one, or a gross past the bound', () => {
    const ok = { month: '2026-09', grossMinor: 1_000, currency: 'USD' };
    expect(SdkRevShareDeclarationSchema.safeParse(ok).success).toBe(true);
    expect(SdkRevShareDeclarationSchema.safeParse({ ...ok, month: '2026-13' }).success).toBe(false);
    expect(SdkRevShareDeclarationSchema.safeParse({ ...ok, grossMinor: -1 }).success).toBe(false);
    expect(
      SdkRevShareDeclarationSchema.safeParse({ ...ok, grossMinor: 100_000_000_001 }).success,
    ).toBe(false);
    expect(SdkRevShareDeclarationSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('carries the billing standing on the licence and both bases on a bill', () => {
    expect(SdkLicenceSchema.shape.billingStatus.options).toEqual(['current', 'past_due']);
    const bill = {
      id: '0a0a0a0a-0000-4000-8000-000000000001',
      licenceId: '0a0a0a0a-0000-4000-8000-000000000002',
      kind: 'licence',
      month: '2026-09',
      calls: 120,
      grossMinor: null,
      currency: null,
      amountMinor: 0,
      status: 'nothing_due',
      attempts: 0,
      lastError: null,
      createdAt: '2026-10-01T00:25:00.000Z',
      paidAt: null,
    };
    expect(SdkInvoiceSchema.safeParse(bill).success).toBe(true);
  });
});
