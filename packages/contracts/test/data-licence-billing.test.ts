/**
 * Data licence invoicing's pure rules (TASK-106j · `MON-3`; ADR-168). The
 * invoice arithmetic is property-tested over random terms:
 *
 * - an export owes its price **once**, as soon as its term has begun;
 * - a feed owes the full price for **every period its term touches**, no
 *   period twice, none before the term or at/after its end, and every instant
 *   of the term up to "now" lies in a period already owed;
 * - asking later only ever adds periods (what was owed stays owed), so two
 *   billing runs at different instants agree on what they share;
 * - the sum of a licence's invoices is the price times the periods owed.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DATA_EXPORT_PERIOD,
  DATA_LICENCE_INVOICE_STATUSES,
  DATA_LICENSING_REJECTIONS,
  DataLicenceInvoiceSchema,
  DataReleasePeriodSchema,
  FEE_STREAM_CATALOGUE,
  FEE_STREAMS,
  SALE_TRANSACTION_TYPES,
  STREAM_PAYER_AUDIENCES,
  TRANSACTION_TYPES,
  dataLicenceBillingPeriods,
  dataLicenceInvoicePayable,
  dataLicenceInvoiceSettled,
  dataLicenceInvoiceTermsOf,
  dataReleasePeriodBounds,
  dataReleasePeriodOf,
  type DataFeedCadence,
  type DataLicenceDelivery,
} from '../src/index.js';

const DAY = 86_400_000;
const FROM = Date.UTC(2024, 0, 1);
const TO = Date.UTC(2031, 0, 1);

/** A term of up to three years, anywhere in 2024–2030, and an instant to bill up to. */
const termArb = fc
  .record({
    delivery: fc.constantFrom<DataLicenceDelivery>('export', 'feed'),
    cadence: fc.constantFrom<DataFeedCadence>('weekly', 'monthly'),
    start: fc.integer({ min: FROM, max: TO }),
    length: fc.integer({ min: 1, max: 3 * 366 * DAY }),
    untilOffset: fc.integer({ min: -60 * DAY, max: 4 * 366 * DAY }),
  })
  .map(({ delivery, cadence, start, length, untilOffset }) => ({
    licence: {
      delivery,
      cadence: delivery === 'feed' ? cadence : null,
      startsAt: new Date(start),
      endsAt: new Date(start + length),
    },
    until: new Date(start + untilOffset),
  }));

describe('the periods a licence owes for', () => {
  it('an export owes once, from the instant its term begins', () => {
    const licence = {
      delivery: 'export' as const,
      cadence: null,
      startsAt: new Date('2026-10-10T12:00:00.000Z'),
      endsAt: new Date('2027-10-10T12:00:00.000Z'),
    };
    expect(dataLicenceBillingPeriods(licence, new Date('2026-10-10T11:59:59.999Z'))).toEqual([]);
    expect(dataLicenceBillingPeriods(licence, new Date('2026-10-10T12:00:00.000Z'))).toEqual([
      DATA_EXPORT_PERIOD,
    ]);
    // Still once, however long after — and after its end.
    expect(dataLicenceBillingPeriods(licence, new Date('2030-01-01T00:00:00.000Z'))).toEqual([
      DATA_EXPORT_PERIOD,
    ]);
  });

  it('a monthly feed pays each month its term touches, whole', () => {
    const licence = {
      delivery: 'feed' as const,
      cadence: 'monthly' as const,
      startsAt: new Date('2026-10-20T00:00:00.000Z'),
      endsAt: new Date('2027-01-01T00:00:00.000Z'),
    };
    expect(dataLicenceBillingPeriods(licence, new Date('2026-10-20T00:00:00.000Z'))).toEqual([
      '2026-10',
    ]);
    expect(dataLicenceBillingPeriods(licence, new Date('2026-11-01T00:00:00.000Z'))).toEqual([
      '2026-10',
      '2026-11',
    ]);
    // The term ends at January's first instant: January owes nothing.
    expect(dataLicenceBillingPeriods(licence, new Date('2027-06-01T00:00:00.000Z'))).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
  });

  it('a weekly feed counts ISO weeks across a year end', () => {
    const licence = {
      delivery: 'feed' as const,
      cadence: 'weekly' as const,
      // A Wednesday in ISO week 2026-W53 (2026 has 53 ISO weeks).
      startsAt: new Date('2026-12-30T00:00:00.000Z'),
      endsAt: new Date('2027-01-11T00:00:00.000Z'),
    };
    expect(dataLicenceBillingPeriods(licence, new Date('2027-02-01T00:00:00.000Z'))).toEqual([
      '2026-W53',
      '2027-W01',
    ]);
  });

  it('a termination stops the periods that begin at or after it', () => {
    const licence = {
      delivery: 'feed' as const,
      cadence: 'monthly' as const,
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      // Terminated on 1 March: March owes nothing, February does.
      endsAt: new Date('2026-03-01T00:00:00.000Z'),
    };
    expect(dataLicenceBillingPeriods(licence, new Date('2026-12-01T00:00:00.000Z'))).toEqual([
      '2026-01',
      '2026-02',
    ]);
  });

  it('every period owed is a well-formed period that overlaps the term, each once (2 000 runs)', () => {
    fc.assert(
      fc.property(termArb, ({ licence, until }) => {
        const periods = dataLicenceBillingPeriods(licence, until);
        expect(new Set(periods).size).toBe(periods.length);
        for (const period of periods) {
          expect(DataReleasePeriodSchema.safeParse(period).success).toBe(true);
          const bounds = dataReleasePeriodBounds(period);
          if (bounds === null) continue;
          // Overlaps [startsAt, endsAt) and has begun (its share of the term) by `until`.
          expect(bounds.start.getTime()).toBeLessThan(licence.endsAt.getTime());
          expect(bounds.end.getTime()).toBeGreaterThan(licence.startsAt.getTime());
          expect(Math.max(bounds.start.getTime(), licence.startsAt.getTime())).toBeLessThanOrEqual(
            until.getTime(),
          );
        }
        if (licence.delivery === 'export') {
          expect(periods).toEqual(
            until.getTime() >= licence.startsAt.getTime() ? [DATA_EXPORT_PERIOD] : [],
          );
        }
      }),
      { numRuns: 2_000 },
    );
    // 2 000 runs over multi-year terms outlast the 5 s default on a loaded CI runner
    // (run 46073763870); the property, not the budget, is what this test is about.
  }, 30_000);

  it('every instant of the term so far lies in a period owed (1 000 runs)', () => {
    fc.assert(
      fc.property(
        termArb.filter(({ licence }) => licence.delivery === 'feed'),
        fc.double({ min: 0, max: 1, noNaN: true }),
        ({ licence, until }, fraction) => {
          const last = Math.min(licence.endsAt.getTime() - 1, until.getTime());
          if (last < licence.startsAt.getTime()) return;
          const at = Math.floor(
            licence.startsAt.getTime() + fraction * (last - licence.startsAt.getTime()),
          );
          const periods = dataLicenceBillingPeriods(licence, until);
          expect(periods).toContain(dataReleasePeriodOf('feed', licence.cadence, new Date(at)));
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it('asking later only adds periods: what was owed stays owed (1 000 runs)', () => {
    fc.assert(
      fc.property(termArb, fc.integer({ min: 0, max: 400 * DAY }), ({ licence, until }, more) => {
        const earlier = dataLicenceBillingPeriods(licence, until);
        const later = dataLicenceBillingPeriods(licence, new Date(until.getTime() + more));
        expect(later.slice(0, earlier.length)).toEqual(earlier);
      }),
      { numRuns: 1_000 },
    );
  });

  it('a feed never owes more periods than its term can touch (1 000 runs)', () => {
    fc.assert(
      fc.property(termArb, ({ licence }) => {
        const periods = dataLicenceBillingPeriods(licence, licence.endsAt);
        const span = licence.endsAt.getTime() - licence.startsAt.getTime();
        if (licence.delivery === 'export') {
          expect(periods).toHaveLength(1);
        } else if (licence.cadence === 'weekly') {
          expect(periods.length).toBeLessThanOrEqual(Math.ceil(span / (7 * DAY)) + 1);
        } else {
          expect(periods.length).toBeLessThanOrEqual(Math.ceil(span / (28 * DAY)) + 1);
        }
        expect(periods.length).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 1_000 },
    );
  });

  it('period bounds are contiguous and hold their own instants', () => {
    expect(dataReleasePeriodBounds(DATA_EXPORT_PERIOD)).toBeNull();
    expect(dataReleasePeriodBounds('2026-12')).toEqual({
      start: new Date('2026-12-01T00:00:00.000Z'),
      end: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(dataReleasePeriodBounds('2025-W01')).toEqual({
      start: new Date('2024-12-30T00:00:00.000Z'),
      end: new Date('2025-01-06T00:00:00.000Z'),
    });
    expect(() => dataReleasePeriodBounds('nonsense')).toThrow(RangeError);
    fc.assert(
      fc.property(
        fc.integer({ min: FROM, max: TO }),
        fc.constantFrom<DataFeedCadence>('weekly', 'monthly'),
        (at, cadence) => {
          const period = dataReleasePeriodOf('feed', cadence, new Date(at));
          const bounds = dataReleasePeriodBounds(period);
          expect(bounds).not.toBeNull();
          expect(bounds!.start.getTime()).toBeLessThanOrEqual(at);
          expect(at).toBeLessThan(bounds!.end.getTime());
          expect(dataReleasePeriodOf('feed', cadence, bounds!.end)).not.toBe(period);
        },
      ),
      { numRuns: 2_000 },
    );
  });
});

describe('the invoice arithmetic', () => {
  it('charges the whole agreed price, and a free period is never a charge', () => {
    expect(dataLicenceInvoiceTermsOf(125_000)).toEqual({
      amountMinor: 125_000,
      status: 'pending',
    });
    expect(dataLicenceInvoiceTermsOf(0)).toEqual({ amountMinor: 0, status: 'nothing_due' });
    expect(() => dataLicenceInvoiceTermsOf(-1)).toThrow(RangeError);
    expect(() => dataLicenceInvoiceTermsOf(1.5)).toThrow(RangeError);
  });

  it('a licence’s invoices sum to the price times the periods owed (1 000 runs)', () => {
    fc.assert(
      fc.property(termArb, fc.integer({ min: 0, max: 10_000_000 }), ({ licence, until }, price) => {
        const periods = dataLicenceBillingPeriods(licence, until);
        const invoices = periods.map(() => dataLicenceInvoiceTermsOf(price));
        const total = invoices.reduce((sum, invoice) => sum + invoice.amountMinor, 0);
        expect(total).toBe(price * periods.length);
        for (const invoice of invoices) {
          expect(invoice.status === 'nothing_due').toBe(invoice.amountMinor === 0);
        }
      }),
      { numRuns: 1_000 },
    );
  });

  it('only paid or free periods deliver, and only a failed invoice is paid by hand', () => {
    expect(DATA_LICENCE_INVOICE_STATUSES.filter(dataLicenceInvoiceSettled)).toEqual([
      'paid',
      'nothing_due',
    ]);
    expect(DATA_LICENCE_INVOICE_STATUSES.filter(dataLicenceInvoicePayable)).toEqual(['failed']);
  });

  it('the wire shape is strict', () => {
    const invoice = {
      id: '00000000-0000-4000-8000-000000000001',
      licenceId: '00000000-0000-4000-8000-000000000002',
      businessId: '00000000-0000-4000-8000-000000000003',
      period: '2026-W40',
      currency: 'USD',
      amountMinor: 5000,
      status: 'failed',
      attempts: 1,
      lastError: 'card_declined',
      createdAt: '2026-10-05T00:40:00.000Z',
      paidAt: null,
    };
    expect(DataLicenceInvoiceSchema.safeParse(invoice).success).toBe(true);
    expect(DataLicenceInvoiceSchema.safeParse({ ...invoice, payerUserId: null }).success).toBe(
      false,
    );
  });
});

describe('the catalogues', () => {
  it('names the stream, the sale and its payer', () => {
    expect(FEE_STREAMS).toContain('data_licence');
    expect(FEE_STREAM_CATALOGUE.data_licence).toEqual({
      wave: 'second_wave',
      named: 'data licensing',
    });
    expect(STREAM_PAYER_AUDIENCES.data_licence).toEqual(['business']);
    expect(TRANSACTION_TYPES).toContain('data_licence');
    expect(SALE_TRANSACTION_TYPES).toContain('data_licence');
  });

  it('words every billing refusal', () => {
    for (const reason of [
      'past_due',
      'payment_pending',
      'no_payment_method',
      'not_payable',
      'payments_frozen',
      'unknown_method',
      'payments_unavailable',
    ]) {
      expect(DATA_LICENSING_REJECTIONS).toContain(reason);
    }
  });
});
