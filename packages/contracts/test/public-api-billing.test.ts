/**
 * P91b · the public API's invoice terms, abuse detectors and usage alerts —
 * the pure rules the billing run, the scan and the rollup ask (ADR-119).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  API_ABUSE_KINDS,
  API_ABUSE_SIGNAL_OF,
  API_USAGE_SIGNALS,
  ApiAbuseThresholdsSchema,
  ApiApplicationSchema,
  ApiInvoiceSchema,
  apiAbuseScanConfigured,
  apiInvoiceTerms,
  apiUsageAlertsDue,
  detectApiAbuse,
  type ApiAbuseThresholds,
} from '../src/index.js';

const minor = fc.integer({ min: 0, max: 1_000_000_000 });

describe('apiInvoiceTerms', () => {
  it('is the tier price plus the overage, and nothing_due exactly when that is zero', () => {
    fc.assert(
      fc.property(minor, minor, (price, overage) => {
        const terms = apiInvoiceTerms(price, overage);
        expect(terms.amountMinor).toBe(price + overage);
        expect(terms.planPriceMinor).toBe(price);
        expect(terms.overageAmountMinor).toBe(overage);
        expect(terms.status === 'nothing_due').toBe(price + overage === 0);
      }),
    );
  });

  it('refuses an amount that is negative, fractional or unsafe', () => {
    expect(() => apiInvoiceTerms(-1, 0)).toThrow(RangeError);
    expect(() => apiInvoiceTerms(0, 0.5)).toThrow(RangeError);
    expect(() => apiInvoiceTerms(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
  });

  it('answers a free month as nothing_due and a priced one as pending', () => {
    expect(apiInvoiceTerms(0, 0).status).toBe('nothing_due');
    expect(apiInvoiceTerms(0, 3).status).toBe('pending');
    expect(apiInvoiceTerms(2_500, 0).status).toBe('pending');
  });
});

describe('detectApiAbuse', () => {
  const thresholds = fc.record({
    burst: fc.option(fc.integer({ min: 1, max: 1_000 }), { nil: null }),
    scrape: fc.option(fc.integer({ min: 1, max: 1_000 }), { nil: null }),
  });
  const counts = fc.record({
    rate_limited: fc.integer({ min: 0, max: 2_000 }),
    paged: fc.integer({ min: 0, max: 2_000 }),
  });

  it('finds a kind exactly when its threshold is set and its signal reaches it', () => {
    fc.assert(
      fc.property(counts, thresholds, (observed, limits) => {
        const findings = detectApiAbuse(observed, limits);
        for (const kind of API_ABUSE_KINDS) {
          const threshold = limits[kind];
          const signal = API_ABUSE_SIGNAL_OF[kind];
          const expected = threshold !== null && observed[signal] >= threshold;
          const finding = findings.find((candidate) => candidate.kind === kind);
          expect(finding !== undefined).toBe(expected);
          if (finding !== undefined) {
            expect(finding).toEqual({ kind, signal, observed: observed[signal], threshold });
          }
        }
      }),
    );
  });

  it('asks nothing while both thresholds are unset — the shipped state', () => {
    const unset: ApiAbuseThresholds = { burst: null, scrape: null };
    expect(apiAbuseScanConfigured(unset)).toBe(false);
    expect(detectApiAbuse({ rate_limited: 1e6, paged: 1e6 }, unset)).toEqual([]);
    expect(apiAbuseScanConfigured({ burst: 5, scrape: null })).toBe(true);
  });

  it('reads a signal that was never counted as zero', () => {
    expect(detectApiAbuse({}, { burst: 1, scrape: 1 })).toEqual([]);
  });

  it('gives each detector one signal, and every signal a detector', () => {
    expect(new Set(Object.values(API_ABUSE_SIGNAL_OF))).toEqual(new Set(API_USAGE_SIGNALS));
  });

  it('refuses a threshold of zero, which would file every application every day', () => {
    expect(ApiAbuseThresholdsSchema.safeParse({ burst: 0, scrape: null }).success).toBe(false);
    expect(ApiAbuseThresholdsSchema.safeParse({ burst: null }).success).toBe(false);
  });
});

describe('apiUsageAlertsDue', () => {
  it('records every reached, unrecorded percentage and announces only the highest', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 2_000 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 300 }), { maxLength: 6 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 300 }), { maxLength: 6 }),
        (calls, included, percents, recorded) => {
          const due = apiUsageAlertsDue(calls, included, percents, recorded);
          const reached = (percent: number) =>
            included > 0 && calls > 0 && calls * 100 >= included * percent;
          const expected = percents
            .filter((percent) => reached(percent) && !recorded.includes(percent))
            .toSorted((a, b) => a - b);
          expect(due.record).toEqual(expected);
          expect(due.notify).toBe(expected.at(-1) ?? null);
        },
      ),
    );
  });

  it('uses integer arithmetic: 80% of 7 is reached at 6, never at 5', () => {
    expect(apiUsageAlertsDue(5, 7, [80], []).notify).toBeNull();
    expect(apiUsageAlertsDue(6, 7, [80], []).notify).toBe(80);
  });

  it('makes one message of two thresholds crossed at once', () => {
    expect(apiUsageAlertsDue(12, 10, [80, 100], [])).toEqual({ notify: 100, record: [80, 100] });
    expect(apiUsageAlertsDue(12, 10, [80, 100], [80])).toEqual({ notify: 100, record: [100] });
    expect(apiUsageAlertsDue(12, 10, [80, 100], [80, 100])).toEqual({ notify: null, record: [] });
  });

  it('has nothing to say about a tier with no allowance', () => {
    expect(apiUsageAlertsDue(1_000, 0, [80, 100], [])).toEqual({ notify: null, record: [] });
  });
});

describe('the wire shapes', () => {
  it('carries the billing standing on an application', () => {
    const application = {
      id: '00000000-0000-4000-8000-000000000001',
      ownerType: 'business',
      businessId: '00000000-0000-4000-8000-000000000002',
      networkId: null,
      name: 'Sync',
      description: null,
      status: 'active',
      suspendedReason: null,
      billingStatus: 'past_due',
      apiPlanId: '00000000-0000-4000-8000-000000000003',
      apiVersion: '1',
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    expect(ApiApplicationSchema.parse(application).billingStatus).toBe('past_due');
    expect(ApiApplicationSchema.safeParse({ ...application, billingStatus: 'late' }).success).toBe(
      false,
    );
  });

  it('refuses an invoice that carries a field it does not describe', () => {
    const invoice = {
      id: '00000000-0000-4000-8000-000000000001',
      applicationId: '00000000-0000-4000-8000-000000000002',
      ownerType: 'business',
      businessId: '00000000-0000-4000-8000-000000000003',
      networkId: null,
      month: '2026-08',
      apiPlanId: '00000000-0000-4000-8000-000000000004',
      planPriceMinor: 2_500,
      overageCalls: 4,
      overageAmountMinor: 4,
      amountMinor: 2_504,
      currency: 'USD',
      status: 'paid',
      attempts: 1,
      lastError: null,
      createdAt: '2026-09-01T00:20:00.000Z',
      paidAt: '2026-09-01T00:20:01.000Z',
    };
    expect(ApiInvoiceSchema.parse(invoice)).toEqual(invoice);
    expect(ApiInvoiceSchema.safeParse({ ...invoice, billingUserId: null }).success).toBe(false);
  });
});
