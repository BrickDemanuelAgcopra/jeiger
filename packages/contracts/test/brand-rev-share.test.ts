/**
 * A brand operator's share of JEIGER's fee (TASK-107i · `MON-4`; ADR-171).
 * Property-tested:
 *
 * - an accrual is never negative and never more than JEIGER's fee;
 * - the reversals of a charge sum to `floor(accrual × returned ÷ charge)`
 *   whatever order its returns are seen in — the whole accrual once it is
 *   fully returned, never more;
 * - over random histories of charges, returns, accrual sweeps and payout runs
 *   (ADR-167's `affiliatePayoutOf`), what was paid plus the net still
 *   unclaimed equals the net of every entry, and no entry is paid twice.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BRAND_PAYOUT_STATUSES,
  BRAND_REJECTIONS,
  BRAND_REV_SHARE_CHARGE_STATUSES,
  BrandPayoutListQuerySchema,
  BrandRevShareSchema,
  CONFIG_KEYS,
  CONFIG_KEYS_WITHOUT_DEFAULT,
  FEE_STREAMS,
  FEE_STREAM_CATALOGUE,
  STREAM_PAYER_AUDIENCES,
  TRANSACTION_TRANSITIONS,
  affiliatePayoutOf,
  brandPayoutRetryable,
  brandRevShareAccrualOf,
  brandRevShareReversalOf,
  type AffiliatePayoutCandidate,
} from '../src/index.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

function defaultOf(key: string): unknown {
  return (
    CONFIG_KEYS.find((definition) => definition.key === key) as { default?: unknown } | undefined
  )?.default;
}

/** The reversals of one charge, its returns seen in the order given. */
function reversalsOf(accrualMinor: number, chargeMinor: number, returns: readonly number[]) {
  let returnedMinor = 0;
  let reversedMinor = 0;
  return returns.map((amount) => {
    returnedMinor += amount;
    const reversal = brandRevShareReversalOf({
      accrualMinor,
      chargeMinor,
      returnedMinor,
      reversedMinor,
    });
    reversedMinor += reversal;
    return reversal;
  });
}

/** A charge and a split of (some of) it into returns, never past the charge. */
const chargeWithReturns = fc
  .record({
    chargeMinor: fc.integer({ min: 1, max: 10_000_000 }),
    feeShare: fc.double({ min: 0, max: 1, noNaN: true }),
    accrualShare: fc.double({ min: 0, max: 1, noNaN: true }),
    cuts: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { maxLength: 6 }),
    full: fc.boolean(),
  })
  .map(({ chargeMinor, feeShare, accrualShare, cuts, full }) => {
    const feeMinor = Math.floor(chargeMinor * feeShare);
    const accrualMinor = Math.floor(feeMinor * accrualShare);
    const points = [...cuts.map((cut) => Math.floor(cut * chargeMinor)), 0];
    if (full) points.push(chargeMinor);
    const sorted = [...new Set(points)].toSorted((a, b) => a - b);
    const returns = sorted.slice(1).map((point, index) => point - (sorted[index] as number));
    return { chargeMinor, feeMinor, accrualMinor, returns, full };
  });

describe('brandRevShareAccrualOf', () => {
  it('is the resolved share, capped at the fee, and nothing when unpriced', () => {
    expect(brandRevShareAccrualOf(1_000, 300)).toBe(300);
    expect(brandRevShareAccrualOf(1_000, 1_500)).toBe(1_000);
    expect(brandRevShareAccrualOf(1_000, null)).toBe(0);
    expect(brandRevShareAccrualOf(0, 50)).toBe(0);
    expect(() => brandRevShareAccrualOf(-1, 0)).toThrow(RangeError);
    expect(() => brandRevShareAccrualOf(1.5, 0)).toThrow(RangeError);
  });

  it('never pays the operator more than JEIGER earned, nor less than nothing', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.option(fc.integer({ min: -1_000, max: 2_000_000_000 }), { nil: null }),
        (fee, resolved) => {
          const share = brandRevShareAccrualOf(fee, resolved);
          expect(share).toBeGreaterThanOrEqual(0);
          expect(share).toBeLessThanOrEqual(fee);
          if (resolved !== null && resolved >= 0 && resolved <= fee) expect(share).toBe(resolved);
        },
      ),
      { numRuns: 2_000 },
    );
  });
});

describe('brandRevShareReversalOf', () => {
  it('reverses the share of what was returned, cumulatively rounded down', () => {
    // 333 of a 1 000 charge, returned in thirds: 111, 111, then the remainder.
    expect(reversalsOf(333, 1_000, [333, 333, 334])).toEqual([110, 111, 112]);
    expect(reversalsOf(333, 1_000, [1_000])).toEqual([333]);
    expect(reversalsOf(0, 1_000, [1_000])).toEqual([0]);
    // A return past the charge reverses no more than the whole share.
    expect(reversalsOf(500, 1_000, [900, 900])).toEqual([450, 50]);
  });

  it('refuses a negative or fractional figure', () => {
    expect(() =>
      brandRevShareReversalOf({
        accrualMinor: 1,
        chargeMinor: 1,
        returnedMinor: -1,
        reversedMinor: 0,
      }),
    ).toThrow(RangeError);
  });

  it('sums to floor(accrual × returned ÷ charge) whatever order the returns arrive in', () => {
    fc.assert(
      fc.property(
        chargeWithReturns.chain((charge) =>
          fc.record({
            charge: fc.constant(charge),
            order: fc.shuffledSubarray(charge.returns, {
              minLength: charge.returns.length,
              maxLength: charge.returns.length,
            }),
          }),
        ),
        ({ charge, order }) => {
          const reversals = reversalsOf(charge.accrualMinor, charge.chargeMinor, order);
          const returned = order.reduce((sum, amount) => sum + amount, 0);
          const total = reversals.reduce((sum, amount) => sum + amount, 0);
          expect(reversals.every((amount) => amount >= 0)).toBe(true);
          expect(total).toBe(
            Number((BigInt(charge.accrualMinor) * BigInt(returned)) / BigInt(charge.chargeMinor)),
          );
          expect(total).toBeLessThanOrEqual(charge.accrualMinor);
          if (charge.full) expect(total).toBe(charge.accrualMinor);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('stays exact past 2^53 of intermediate product', () => {
    expect(
      brandRevShareReversalOf({
        accrualMinor: 900_000_000_000,
        chargeMinor: 1_000_000_000_000,
        returnedMinor: 999_999_999_999,
        reversedMinor: 0,
      }),
    ).toBe(899_999_999_999);
  });
});

describe('a brand’s accruals, reversals and payouts over time', () => {
  /**
   * One history: charges accrue at a random day, each of their returns lands
   * later, and payout runs happen on random days under one hold and minimum.
   */
  const history = fc.record({
    charges: fc.array(
      fc.record({
        charge: chargeWithReturns,
        day: fc.integer({ min: 0, max: 40 }),
        returnDays: fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 7, maxLength: 7 }),
      }),
      { maxLength: 12 },
    ),
    runs: fc.array(fc.integer({ min: 0, max: 80 }), { maxLength: 10 }),
    holdDays: fc.integer({ min: 0, max: 14 }),
    minimumMinor: fc.integer({ min: 1, max: 50_000 }),
  });

  it('pays every entry at most once, and paid plus unclaimed is the net of everything', () => {
    fc.assert(
      fc.property(history, ({ charges, runs, holdDays, minimumMinor }) => {
        const entries: (AffiliatePayoutCandidate & { readonly signed: number })[] = [];
        charges.forEach(({ charge, day, returnDays }, c) => {
          entries.push({
            id: `a${c}`,
            kind: 'accrual',
            amountMinor: charge.accrualMinor,
            createdAt: new Date(T0 + day * DAY),
            signed: charge.accrualMinor,
          });
          reversalsOf(charge.accrualMinor, charge.chargeMinor, charge.returns).forEach(
            (amountMinor, r) => {
              entries.push({
                id: `r${c}.${r}`,
                kind: 'reversal',
                amountMinor,
                createdAt: new Date(T0 + (day + (returnDays[r] ?? 0)) * DAY + 1),
                signed: -amountMinor,
              });
            },
          );
        });

        const claimed = new Set<string>();
        let paid = 0;
        for (const runDay of runs.toSorted((a, b) => a - b)) {
          const now = new Date(T0 + runDay * DAY + DAY / 2);
          // Only what exists by the run, and only what no payout has claimed.
          const open = entries.filter(
            (entry) => entry.createdAt <= now && !claimed.has(entry.id) && entry.amountMinor > 0,
          );
          const decision = affiliatePayoutOf(open, { holdDays, minimumMinor }, now);
          if (decision === null) continue;
          expect(decision.amountMinor).toBeGreaterThanOrEqual(minimumMinor);
          for (const id of decision.entryIds) {
            expect(claimed.has(id)).toBe(false);
            claimed.add(id);
          }
          paid += decision.amountMinor;
        }

        const net = entries.reduce((sum, entry) => sum + entry.signed, 0);
        const unclaimed = entries
          .filter((entry) => !claimed.has(entry.id))
          .reduce((sum, entry) => sum + entry.signed, 0);
        expect(paid + unclaimed).toBe(net);
        expect(net).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 1_000 },
    );
  });
});

describe('the catalogue', () => {
  it('files brand_rev_share as a later MON-4 stream JEIGER pays', () => {
    expect(FEE_STREAMS).toContain('brand_rev_share');
    expect(FEE_STREAM_CATALOGUE.brand_rev_share).toEqual({
      wave: 'later',
      named: 'white-label/multi-brand',
    });
    expect(STREAM_PAYER_AUDIENCES.brand_rev_share).toEqual([]);
  });

  it('accrues only charges whose money arrived', () => {
    // Every listed status is succeeded or reachable only through it.
    const reachable = new Set<string>(['succeeded']);
    for (let grew = true; grew;) {
      grew = false;
      for (const from of reachable) {
        for (const to of TRANSACTION_TRANSITIONS[from as keyof typeof TRANSACTION_TRANSITIONS]) {
          if (!reachable.has(to)) {
            reachable.add(to);
            grew = true;
          }
        }
      }
    }
    expect([...reachable].toSorted()).toEqual([...BRAND_REV_SHARE_CHARGE_STATUSES].toSorted());
  });

  it('ships no hold, no minimum and an hourly run', () => {
    expect(CONFIG_KEYS_WITHOUT_DEFAULT).toContain('brand.rev_share_hold_days');
    expect(defaultOf('brand.rev_share_minimums')).toEqual({});
    expect(defaultOf('brand.rev_share_cron')).toBe('55 * * * *');
  });

  it('retries only a failed payout by hand', () => {
    expect(BRAND_PAYOUT_STATUSES.filter(brandPayoutRetryable)).toEqual(['failed']);
    expect(BRAND_REJECTIONS).toContain('not_retryable');
  });
});

describe('the read schemas', () => {
  const id = '00000000-0000-4000-8000-000000000001';

  it('reads an operator’s balance and payouts', () => {
    expect(
      BrandRevShareSchema.parse({
        brandId: id,
        holdDays: null,
        payoutAccountReady: false,
        balances: [{ currency: 'USD', payableMinor: -40, holdingMinor: 100, minimumMinor: null }],
        items: [
          {
            id,
            brandId: id,
            partnerId: id,
            currency: 'USD',
            amountMinor: 500,
            status: 'failed',
            attempts: 1,
            lastError: 'no_payout_account',
            createdAt: '2026-10-08T00:00:00.000Z',
            paidAt: null,
            lines: [
              {
                transactionId: id,
                kind: 'accrual',
                basisMinor: 1_000,
                amountMinor: 500,
                createdAt: '2026-10-01T00:00:00.000Z',
              },
            ],
          },
        ],
        nextAfter: null,
      }),
    ).toBeTruthy();
  });

  it('pages the console’s list by brand and status', () => {
    expect(BrandPayoutListQuerySchema.parse({ status: 'failed', limit: '20' })).toEqual({
      status: 'failed',
      limit: 20,
    });
    expect(BrandPayoutListQuerySchema.safeParse({ status: 'lost' }).success).toBe(false);
    expect(BrandPayoutListQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });
});
