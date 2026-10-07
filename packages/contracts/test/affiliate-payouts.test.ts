/**
 * Affiliate payouts' arithmetic (TASK-106i · `MON-4`; ADR-167). Property-tested
 * over random histories of accruals, reversals and payout runs:
 *
 * - a payout is never below the currency's minimum, and never zero or negative;
 * - no accrual is paid inside its hold, and a reversal is carried at once;
 * - every entry is claimed at most once;
 * - what was paid plus the net still unclaimed equals the net of every entry.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AFFILIATE_PAYOUT_STATUSES,
  AffiliatePayoutSchema,
  BusinessAffiliatePayoutsSchema,
  PartnerInputSchema,
  PartnerUpdateSchema,
  affiliateAccrualMatured,
  affiliateBalanceOf,
  affiliateNetOf,
  affiliatePayoutOf,
  affiliatePayoutRetryable,
  CONFIG_KEYS,
  type AffiliatePayoutCandidate,
} from '../src/index.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
const at = (day: number, ms = 0): Date => new Date(T0 + day * DAY + ms);

const accrual = (id: string, amountMinor: number, createdAt: Date): AffiliatePayoutCandidate => ({
  id,
  kind: 'accrual',
  amountMinor,
  createdAt,
});
const reversal = (id: string, amountMinor: number, createdAt: Date): AffiliatePayoutCandidate => ({
  id,
  kind: 'reversal',
  amountMinor,
  createdAt,
});

function defaultOf(key: string): unknown {
  return (
    CONFIG_KEYS.find((definition) => definition.key === key) as { default?: unknown } | undefined
  )?.default;
}

describe('affiliatePayoutOf', () => {
  it('pays matured accruals once they reach the minimum', () => {
    const entries = [accrual('a', 600, at(0)), accrual('b', 500, at(5))];
    expect(affiliatePayoutOf(entries, { holdDays: 7, minimumMinor: 500 }, at(6))).toBeNull();
    expect(affiliatePayoutOf(entries, { holdDays: 7, minimumMinor: 500 }, at(7))).toEqual({
      entryIds: ['a'],
      amountMinor: 600,
    });
    expect(affiliatePayoutOf(entries, { holdDays: 7, minimumMinor: 500 }, at(12))).toEqual({
      entryIds: ['a', 'b'],
      amountMinor: 1_100,
    });
  });

  it('holds an accrual until the last millisecond of its hold has passed', () => {
    const entries = [accrual('a', 900, at(0))];
    const rules = { holdDays: 3, minimumMinor: 1 };
    expect(affiliatePayoutOf(entries, rules, at(3, -1))).toBeNull();
    expect(affiliatePayoutOf(entries, rules, at(3))?.amountMinor).toBe(900);
    expect(affiliateAccrualMatured(at(0), 0, at(0))).toBe(true);
  });

  it('carries a reversal at once, against the matured accruals', () => {
    // `a` was paid on an earlier payout; its reversal arrives afterwards.
    const entries = [reversal('ra', 400, at(10)), accrual('b', 1_000, at(1))];
    expect(affiliatePayoutOf(entries, { holdDays: 7, minimumMinor: 500 }, at(10))).toEqual({
      entryIds: ['ra', 'b'],
      amountMinor: 600,
    });
    // Below the minimum once the reversal is netted: nothing is claimed, both wait.
    expect(affiliatePayoutOf(entries, { holdDays: 7, minimumMinor: 700 }, at(10))).toBeNull();
  });

  it('never pays a net at or below zero, whatever the minimum', () => {
    const entries = [reversal('r', 500, at(0)), accrual('a', 500, at(0))];
    expect(affiliatePayoutOf(entries, { holdDays: 0, minimumMinor: 1 }, at(1))).toBeNull();
  });

  it('refuses rules that cannot be applied', () => {
    expect(() => affiliatePayoutOf([], { holdDays: -1, minimumMinor: 1 }, at(0))).toThrow(
      RangeError,
    );
    expect(() => affiliatePayoutOf([], { holdDays: 1, minimumMinor: 0 }, at(0))).toThrow(
      RangeError,
    );
    expect(() => affiliatePayoutOf([], { holdDays: 1.5, minimumMinor: 1 }, at(0))).toThrow(
      RangeError,
    );
  });

  /*
   * A history: accruals written on given days, some reversed later, and
   * payout runs on given days — simulated the way the run applies it (claim
   * what the decision names, keep the rest).
   */
  const history = fc.record({
    holdDays: fc.integer({ min: 0, max: 30 }),
    minimumMinor: fc.integer({ min: 1, max: 5_000 }),
    accruals: fc.array(
      fc.record({
        day: fc.integer({ min: 0, max: 90 }),
        amountMinor: fc.integer({ min: 1, max: 10_000 }),
        reversedAfterDays: fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
      }),
      { maxLength: 30 },
    ),
    runDays: fc.array(fc.integer({ min: 0, max: 200 }), { maxLength: 25 }),
  });

  it('pays every entry at most once, never below the minimum, and conserves the net', () => {
    fc.assert(
      fc.property(history, ({ holdDays, minimumMinor, accruals, runDays }) => {
        const all: AffiliatePayoutCandidate[] = [];
        accruals.forEach((item, index) => {
          all.push(accrual(`a${index}`, item.amountMinor, at(item.day)));
          if (item.reversedAfterDays !== null) {
            all.push(
              reversal(`r${index}`, item.amountMinor, at(item.day + item.reversedAfterDays)),
            );
          }
        });
        const runs = runDays.toSorted((a, b) => a - b).map((day) => at(day, 1));
        const claimed = new Set<string>();
        let paid = 0;
        for (const now of runs) {
          // What exists at the run: entries written by then, not yet claimed.
          const open = all.filter(
            (entry) => entry.createdAt.getTime() <= now.getTime() && !claimed.has(entry.id),
          );
          const decision = affiliatePayoutOf(open, { holdDays, minimumMinor }, now);
          if (decision === null) continue;
          expect(decision.amountMinor).toBeGreaterThanOrEqual(minimumMinor);
          expect(decision.amountMinor).toBe(
            affiliateNetOf(open.filter((entry) => decision.entryIds.includes(entry.id))),
          );
          for (const id of decision.entryIds) {
            expect(claimed.has(id)).toBe(false);
            claimed.add(id);
            const entry = open.find((candidate) => candidate.id === id);
            if (entry?.kind === 'accrual') {
              expect(affiliateAccrualMatured(entry.createdAt, holdDays, now)).toBe(true);
            }
          }
          // A reversal open at the run is carried by the payout the run makes.
          for (const entry of open) {
            if (entry.kind === 'reversal') expect(decision.entryIds).toContain(entry.id);
          }
          paid += decision.amountMinor;
        }
        const unclaimed = all.filter((entry) => !claimed.has(entry.id));
        expect(paid + affiliateNetOf(unclaimed)).toBe(affiliateNetOf(all));
      }),
      { numRuns: 2_000 },
    );
  });

  it('is decided by the entries alone, whatever order they come in', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom('accrual' as const, 'reversal' as const),
            amountMinor: fc.integer({ min: 1, max: 5_000 }),
            day: fc.integer({ min: 0, max: 30 }),
          }),
          { maxLength: 20 },
        ),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 1, max: 3_000 }),
        (items, holdDays, minimumMinor) => {
          const entries = items.map((item, index) => ({
            id: `e${index}`,
            kind: item.kind,
            amountMinor: item.amountMinor,
            createdAt: at(item.day),
          }));
          const now = at(20);
          const forward = affiliatePayoutOf(entries, { holdDays, minimumMinor }, now);
          const backward = affiliatePayoutOf(entries.toReversed(), { holdDays, minimumMinor }, now);
          expect(backward?.amountMinor ?? null).toBe(forward?.amountMinor ?? null);
          expect(new Set(backward?.entryIds ?? [])).toEqual(new Set(forward?.entryIds ?? []));
        },
      ),
      { numRuns: 1_000 },
    );
  });
});

describe('affiliateBalanceOf', () => {
  it('splits what is payable from what is still held, and carries reversals negative', () => {
    const entries = [
      accrual('a', 700, at(0)),
      accrual('b', 300, at(9)),
      reversal('r', 1_000, at(9)),
    ];
    expect(affiliateBalanceOf(entries, 7, at(10))).toEqual({
      payableMinor: -300,
      holdingMinor: 300,
    });
    // No hold set: every accrual is held, nothing is payable but the carried reversal.
    expect(affiliateBalanceOf(entries, null, at(10))).toEqual({
      payableMinor: -1_000,
      holdingMinor: 1_000,
    });
  });

  it('agrees with the decision: payable is what a payout would carry', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom('accrual' as const, 'reversal' as const),
            amountMinor: fc.integer({ min: 1, max: 5_000 }),
            day: fc.integer({ min: 0, max: 30 }),
          }),
          { maxLength: 20 },
        ),
        fc.integer({ min: 0, max: 10 }),
        (items, holdDays) => {
          const entries = items.map((item, index) => ({
            id: `e${index}`,
            kind: item.kind,
            amountMinor: item.amountMinor,
            createdAt: at(item.day),
          }));
          const now = at(25);
          const { payableMinor, holdingMinor } = affiliateBalanceOf(entries, holdDays, now);
          const decision = affiliatePayoutOf(entries, { holdDays, minimumMinor: 1 }, now);
          expect(decision?.amountMinor ?? null).toBe(payableMinor >= 1 ? payableMinor : null);
          expect(payableMinor + holdingMinor).toBe(affiliateNetOf(entries));
        },
      ),
      { numRuns: 1_000 },
    );
  });
});

describe('payout shapes and keys', () => {
  it('retries only a failed payout', () => {
    expect(AFFILIATE_PAYOUT_STATUSES.filter(affiliatePayoutRetryable)).toEqual(['failed']);
  });

  it('reads a payout and a business balance strictly', () => {
    const payout = {
      id: '00000000-0000-4000-8000-000000000001',
      partnerId: '00000000-0000-4000-8000-000000000002',
      currency: 'USD',
      amountMinor: 600,
      status: 'paid',
      attempts: 1,
      lastError: null,
      createdAt: '2026-01-08T00:00:00.000Z',
      paidAt: '2026-01-08T00:00:01.000Z',
      lines: [
        {
          conversionId: '00000000-0000-4000-8000-000000000003',
          kind: 'accrual',
          amountMinor: 600,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    expect(AffiliatePayoutSchema.parse(payout)).toEqual(payout);
    expect(AffiliatePayoutSchema.safeParse({ ...payout, amountMinor: 0 }).success).toBe(false);
    expect(AffiliatePayoutSchema.safeParse({ ...payout, transferId: 'tr_1' }).success).toBe(false);
    expect(
      BusinessAffiliatePayoutsSchema.parse({
        holdDays: null,
        balances: [{ currency: 'USD', payableMinor: -300, holdingMinor: 0, minimumMinor: null }],
        items: [payout],
        nextAfter: null,
      }).balances[0]?.payableMinor,
    ).toBe(-300);
  });

  it('lets an integration partner name its ordering provider, absent or cleared', () => {
    const base = {
      kind: 'integration',
      name: 'Courier Co',
      country: 'US',
      businessId: null,
      userId: null,
      website: null,
      notes: null,
    };
    expect(PartnerInputSchema.parse(base).orderingProvider).toBeUndefined();
    expect(
      PartnerInputSchema.parse({ ...base, orderingProvider: 'courier' }).orderingProvider,
    ).toBe('courier');
    expect(PartnerInputSchema.safeParse({ ...base, orderingProvider: 'Bad Key' }).success).toBe(
      false,
    );
    expect(
      PartnerUpdateSchema.parse({ name: 'x', website: null, notes: null, orderingProvider: null })
        .orderingProvider,
    ).toBeNull();
  });

  it('ships no hold and no minimum, so nothing is paid until both are written', () => {
    expect(CONFIG_KEYS.some((definition) => definition.key === 'affiliates.payout_hold_days')).toBe(
      true,
    );
    expect(defaultOf('affiliates.payout_hold_days')).toBeUndefined();
    expect(defaultOf('affiliates.payout_minimums')).toEqual({});
    expect(defaultOf('affiliates.payout_cron')).toBe('50 * * * *');
  });
});
