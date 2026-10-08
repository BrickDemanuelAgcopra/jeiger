/**
 * P92a · TASK-092a — the attribution rule (`MON-5`).
 *
 * Swept exhaustively over every transaction type × fee earned or not × account
 * payer or not, because the rule is a table and a table is cheap to hold still
 * in full: a later type added to `TRANSACTION_TYPES` lands in one of the three
 * branches and this file says which.
 */

import { describe, expect, it } from 'vitest';

import {
  ATTRIBUTION_DIMENSIONS,
  AttributionCoverageSchema,
  FEE_STREAMS,
  SALE_TRANSACTION_TYPES,
  STREAM_PAYER_AUDIENCES,
  TRANSACTION_TYPES,
  attributionCoverageOf,
  attributionGapsOf,
  payerAudiencesOf,
  requiredAttributionOf,
  type AttributableRow,
  type TransactionType,
} from '../src/index.js';

const full = (type: TransactionType, feeAmount = 10): AttributableRow => ({
  type,
  feeAmount,
  payerId: 'payer',
  stream: 'consumables',
  region: 'GB',
  planId: 'plan',
  surface: 'checkout',
  partnerId: null,
});

describe('requiredAttributionOf', () => {
  it('holds every sale to stream, region and surface, and to the plan when an account paid', () => {
    for (const type of SALE_TRANSACTION_TYPES) {
      for (const fee of [0, 1]) {
        expect(requiredAttributionOf(type, fee, true)).toEqual([
          'stream',
          'region',
          'plan',
          'surface',
        ]);
        expect(requiredAttributionOf(type, fee, false)).toEqual(['stream', 'region', 'surface']);
      }
    }
  });

  it('holds a payout or an adjustment to stream and region only when it earned a fee', () => {
    for (const type of ['payout', 'adjustment'] as const) {
      for (const payer of [true, false]) {
        expect(requiredAttributionOf(type, 1, payer)).toEqual(['stream', 'region', 'surface']);
        expect(requiredAttributionOf(type, 0, payer)).toEqual(['surface']);
      }
    }
  });

  it('holds a reversal to its parent’s dimensions and never to a plan', () => {
    for (const type of ['refund', 'chargeback'] as const) {
      for (const payer of [true, false]) {
        for (const fee of [0, 1]) {
          expect(requiredAttributionOf(type, fee, payer)).toEqual(['stream', 'region', 'surface']);
        }
      }
    }
  });

  it('never requires a partner, for any type', () => {
    for (const type of TRANSACTION_TYPES) {
      for (const fee of [0, 1]) {
        for (const payer of [true, false]) {
          expect(requiredAttributionOf(type, fee, payer)).not.toContain('partner');
          expect(requiredAttributionOf(type, fee, payer)).toContain('surface');
        }
      }
    }
  });

  it('files every transaction type in exactly one branch', () => {
    const others = TRANSACTION_TYPES.filter(
      (type) => !(SALE_TRANSACTION_TYPES as readonly string[]).includes(type),
    );
    expect(others.toSorted()).toEqual(['adjustment', 'chargeback', 'order', 'payout', 'refund']);
  });

  it('holds a reported food order to stream, region and surface once it earns a commission (P98a)', () => {
    expect(requiredAttributionOf('order', 150, false)).toEqual(['stream', 'region', 'surface']);
    expect(requiredAttributionOf('order', 0, false)).toEqual(['surface']);
  });
});

describe('attributionGapsOf', () => {
  it('finds nothing missing on a fully attributed row of any type', () => {
    for (const type of TRANSACTION_TYPES) expect(attributionGapsOf(full(type))).toEqual([]);
  });

  it('names each missing required dimension, and treats blank as missing', () => {
    expect(attributionGapsOf({ ...full('ticket'), region: null, planId: '  ' })).toEqual([
      'region',
      'plan',
    ]);
    expect(attributionGapsOf({ ...full('gift'), stream: undefined })).toEqual(['stream']);
  });

  it('does not ask a sale nobody paid from an account for a plan', () => {
    expect(attributionGapsOf({ ...full('ad_spend'), payerId: null, planId: null })).toEqual([]);
  });

  it('lets a payout that earned nothing go without stream or region', () => {
    const payout: AttributableRow = {
      type: 'payout',
      feeAmount: 0,
      payerId: null,
      stream: null,
      region: null,
      planId: null,
      surface: 'system',
    };
    expect(attributionGapsOf(payout)).toEqual([]);
    expect(attributionGapsOf({ ...payout, feeAmount: 50 })).toEqual(['stream', 'region']);
  });

  it('never reports a missing partner', () => {
    for (const type of TRANSACTION_TYPES) {
      expect(attributionGapsOf({ ...full(type), partnerId: null })).not.toContain('partner');
    }
  });

  it('never requires a brand: null is the core (TASK-107b)', () => {
    for (const type of TRANSACTION_TYPES) {
      for (const fee of [0, 1]) {
        for (const payer of [true, false]) {
          expect(requiredAttributionOf(type, fee, payer)).not.toContain('brand');
        }
      }
      expect(attributionGapsOf({ ...full(type), brandId: null })).not.toContain('brand');
    }
  });
});

describe('attributionCoverageOf', () => {
  it('answers null coverage, not zero, over no rows', () => {
    expect(attributionCoverageOf([])).toEqual({
      rows: 0,
      attributed: 0,
      coverage: null,
      byType: [],
    });
  });

  it('sums rows and weighted shapes identically, in TRANSACTION_TYPES order', () => {
    const rows: AttributableRow[] = [
      full('subscription'),
      { ...full('gift'), region: null },
      { ...full('gift'), region: null },
      full('gift'),
    ];
    const one = attributionCoverageOf(rows);
    const grouped = attributionCoverageOf([
      { ...full('gift'), region: null, count: 2 },
      { ...full('gift'), count: 1 },
      { ...full('subscription'), count: 1 },
    ]);
    expect(grouped).toEqual(one);
    expect(one.rows).toBe(4);
    expect(one.attributed).toBe(2);
    expect(one.coverage).toBe(0.5);
    expect(one.byType.map((entry) => entry.type)).toEqual(['subscription', 'gift']);
    expect(one.byType[1]).toEqual({
      type: 'gift',
      rows: 3,
      attributed: 1,
      gaps: { stream: 0, region: 2, plan: 0, surface: 0 },
    });
  });

  it('keeps coverage within 0…1 and parses as the route’s schema', () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let run = 0; run < 200; run += 1) {
      const rows = Array.from({ length: next() % 30 }, () => {
        const type = TRANSACTION_TYPES[next() % TRANSACTION_TYPES.length] ?? 'gift';
        const drop = ATTRIBUTION_DIMENSIONS[next() % ATTRIBUTION_DIMENSIONS.length];
        const row = { ...full(type, next() % 2) } as Record<string, unknown>;
        if (next() % 2 === 0)
          row[drop === 'plan' ? 'planId' : drop === 'partner' ? 'partnerId' : (drop ?? 'stream')] =
            null;
        return row as unknown as AttributableRow;
      });
      const coverage = attributionCoverageOf(rows);
      expect(coverage.attributed).toBeLessThanOrEqual(coverage.rows);
      if (coverage.coverage !== null) {
        expect(coverage.coverage).toBeGreaterThanOrEqual(0);
        expect(coverage.coverage).toBeLessThanOrEqual(1);
      }
      expect(
        AttributionCoverageSchema.safeParse({
          from: '2026-09-01T00:00:00.000Z',
          to: '2026-09-02T00:00:00.000Z',
          ...coverage,
        }).success,
      ).toBe(true);
    }
  });
});

describe('STREAM_PAYER_AUDIENCES', () => {
  it('names at least one audience for every stream an account pays, and only streams', () => {
    expect(Object.keys(STREAM_PAYER_AUDIENCES).toSorted()).toEqual([...FEE_STREAMS].toSorted());
    for (const stream of FEE_STREAMS) {
      // P106c: JEIGER pays an affiliate, so no account's plan is in force (q1110);
      // likewise a network's share (q1126) and a brand operator's (TASK-107i, ADR-171).
      if (
        stream === 'affiliate_commission' ||
        stream === 'ad_syndication_share' ||
        stream === 'brand_rev_share'
      )
        expect(payerAudiencesOf(stream)).toEqual([]);
      else expect(payerAudiencesOf(stream).length, stream).toBeGreaterThan(0);
    }
  });

  it('asks for no audience when there is no stream', () => {
    expect(payerAudiencesOf(null)).toEqual([]);
    expect(payerAudiencesOf(undefined)).toEqual([]);
  });

  it('files each subscription stream under its own audience', () => {
    expect(payerAudiencesOf('subscription_consumer')).toEqual(['consumer']);
    expect(payerAudiencesOf('subscription_business')).toEqual(['business']);
    expect(payerAudiencesOf('subscription_organizer')).toEqual(['organizer']);
  });
});
