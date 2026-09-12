/**
 * The fee engine's pure half — `MON-1` (P26 · TASK-026).
 *
 * TASK-026's second acceptance criterion, **"fee-resolver property tests"**.
 * Two functions are under test and they answer two different questions:
 *
 * - {@link applyFee} — *how much*, which is where a float or a rounding rule
 *   that is not symmetric about zero would cost somebody a cent;
 * - {@link rankFeeCandidates} — *which row*, which is PDD §13's "most specific
 *   active row effective on date" and the place a specificity ladder written as
 *   a score rather than an order goes wrong.
 *
 * The properties are exercised over a deterministic pseudo-random sweep rather
 * than a handful of examples. There is no `fast-check` in this repository and
 * this file does not add one: a seeded LCG over a few thousand cases is enough
 * to cover the boundaries that matter here (zero, one, a clamp on each side,
 * a ladder boundary) and it keeps the failure reproducible without a shrinker.
 */

import { describe, expect, it } from 'vitest';

import {
  applyFee,
  BASIS_POINTS,
  FEE_DIMENSIONS,
  FEE_STREAMS,
  FeeScheduleInputSchema,
  FeeTiersSchema,
  feeDimensionOf,
  feeRowApplies,
  rankFeeCandidates,
  resolveFeeMissing,
  type FeeScheduleRow,
  type FeeTier,
} from '../src/fees.js';

/** A reproducible generator. Mulberry32 — 32 bits of state, uniform enough for this. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const CASES = 3_000;

function row(overrides: Partial<FeeScheduleRow> = {}): FeeScheduleRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    stream: 'commission_gift',
    region: null,
    planId: null,
    partnerId: null,
    effectiveDate: '2026-01-01T00:00:00.000Z',
    feeType: 'pct',
    value: 250,
    tiers: null,
    currency: 'USD',
    min: null,
    max: null,
    active: true,
    note: null,
    updatedBy: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('applyFee', () => {
  it('refuses a base that is not a non-negative integer of minor units', () => {
    // The guard exists because a float base would smuggle a float into the one
    // multiplication in the system that must not have one.
    expect(() => applyFee(row(), -1)).toThrow(RangeError);
    expect(() => applyFee(row(), 10.5)).toThrow(RangeError);
    expect(() => applyFee(row(), Number.NaN)).toThrow(RangeError);
  });

  it('charges zero for a percentage of zero, and the fixed fee for a base of zero', () => {
    // The asymmetry is deliberate and documented: a fixed fee does not depend
    // on the base, because a zero-value order still costs a provider request.
    expect(applyFee(row({ feeType: 'pct', value: 250 }), 0).feeAmount).toBe(0);
    expect(applyFee(row({ feeType: 'fixed', value: 30 }), 0).feeAmount).toBe(30);
  });

  it('rounds halves away from zero rather than to even or toward zero', () => {
    // 1% of 50 minor units is exactly 0.5. `Math.round` and banker's rounding
    // disagree here, and the difference is a cent on every such charge.
    expect(applyFee(row({ feeType: 'pct', value: 100 }), 50).feeAmount).toBe(1);
    // 1% of 149 is 1.49 → 1; of 150 is 1.5 → 2.
    expect(applyFee(row({ feeType: 'pct', value: 100 }), 149).feeAmount).toBe(1);
    expect(applyFee(row({ feeType: 'pct', value: 100 }), 150).feeAmount).toBe(2);
  });

  it('never returns a negative or fractional fee, whatever the row says', () => {
    const next = rng(1);
    for (let index = 0; index < CASES; index += 1) {
      const base = Math.floor(next() * 5_000_000);
      const value = Math.floor(next() * 1_000_000);
      const feeType = next() < 0.5 ? 'pct' : 'fixed';
      const { feeAmount } = applyFee(row({ feeType, value }), base);

      expect(Number.isInteger(feeAmount)).toBe(true);
      expect(feeAmount).toBeGreaterThanOrEqual(0);
    }
  });

  it('never charges more than the base for a percentage at or below 100%', () => {
    // The property a commission engine must have: a 2.9% take cannot exceed
    // the basket. It stops holding above 10 000 bps, which is a *penalty* fee
    // and is deliberately expressible — so the bound is stated for the range
    // where it is meant to hold.
    const next = rng(2);
    for (let index = 0; index < CASES; index += 1) {
      const base = Math.floor(next() * 1_000_000);
      const bps = Math.floor(next() * (BASIS_POINTS + 1));
      expect(applyFee(row({ feeType: 'pct', value: bps }), base).feeAmount).toBeLessThanOrEqual(
        base,
      );
    }
  });

  it('is monotonic in the base: charging more never charges less', () => {
    // The property that makes a fee table safe to publish. A non-monotonic fee
    // means a merchant can pay less by selling more, which is a thing people
    // find.
    const next = rng(3);
    for (let index = 0; index < CASES; index += 1) {
      const left = Math.floor(next() * 200_000);
      const right = left + Math.floor(next() * 200_000);
      const candidate = row({
        feeType: next() < 0.5 ? 'pct' : 'fixed',
        value: Math.floor(next() * 5_000),
        min: next() < 0.3 ? Math.floor(next() * 500) : null,
        max: next() < 0.3 ? Math.floor(next() * 5_000) : null,
      });

      expect(applyFee(candidate, right).feeAmount).toBeGreaterThanOrEqual(
        applyFee(candidate, left).feeAmount,
      );
    }
  });

  it('clamps to `min` and `max`, and a contradictory pair resolves to `min`', () => {
    // Rule 3. `max` is applied first so the floor survives — the direction that
    // never charges less than the platform stated.
    expect(applyFee(row({ feeType: 'pct', value: 100, min: 50 }), 100)).toEqual({
      feeAmount: 50,
      rawAmount: 1,
      clampedBy: 'min',
    });
    expect(applyFee(row({ feeType: 'pct', value: 5_000, max: 100 }), 10_000)).toEqual({
      feeAmount: 100,
      rawAmount: 5_000,
      clampedBy: 'max',
    });
    expect(applyFee(row({ feeType: 'fixed', value: 500, min: 900, max: 100 }), 0).feeAmount).toBe(
      900,
    );
  });

  it('keeps the fee inside the bounds for every generated row', () => {
    const next = rng(4);
    for (let index = 0; index < CASES; index += 1) {
      const base = Math.floor(next() * 500_000);
      const min = Math.floor(next() * 2_000);
      const max = min + Math.floor(next() * 20_000);
      const { feeAmount } = applyFee(
        row({ feeType: 'pct', value: Math.floor(next() * 20_000), min, max }),
        base,
      );

      expect(feeAmount).toBeGreaterThanOrEqual(min);
      expect(feeAmount).toBeLessThanOrEqual(max);
    }
  });

  describe('tiered ladders', () => {
    /** 2.9% + 30 up to 100.00, then 2.4% + 30 above it. */
    const tiers: FeeTier[] = [
      { upTo: 10_000, bps: 290, fixed: 30 },
      { upTo: null, bps: 240, fixed: 0 },
    ];

    it('prices each band marginally rather than pricing the whole amount at one band', () => {
      // At the boundary exactly: 2.9% of 10 000 = 290, plus 30.
      expect(applyFee(row({ feeType: 'tiered', value: null, tiers }), 10_000).feeAmount).toBe(320);
      // One cent over: the same 320, plus 2.4% of 1 cent rounded to 0.
      expect(applyFee(row({ feeType: 'tiered', value: null, tiers }), 10_001).feeAmount).toBe(320);
      // 200.00: 320 for the first band, plus 2.4% of 10 000 = 240.
      expect(applyFee(row({ feeType: 'tiered', value: null, tiers }), 20_000).feeAmount).toBe(560);
    });

    it('has no discontinuity at a boundary', () => {
      // The whole reason the ladder is marginal: one more cent of basket must
      // never cost several dollars of fee.
      const candidate = row({ feeType: 'tiered', value: null, tiers });
      const below = applyFee(candidate, 9_999).feeAmount;
      const above = applyFee(candidate, 10_001).feeAmount;
      expect(above - below).toBeLessThanOrEqual(2);
    });

    it('charges nothing on a zero base, because no rung is reached', () => {
      expect(applyFee(row({ feeType: 'tiered', value: null, tiers }), 0).feeAmount).toBe(0);
    });

    it('stays monotonic across every rung', () => {
      const candidate = row({ feeType: 'tiered', value: null, tiers });
      let previous = 0;
      for (let base = 0; base <= 40_000; base += 137) {
        const current = applyFee(candidate, base).feeAmount;
        expect(current).toBeGreaterThanOrEqual(previous);
        previous = current;
      }
    });

    it('refuses a ladder that descends or is unbounded in the middle', () => {
      expect(
        FeeTiersSchema.safeParse([
          { upTo: 10_000, bps: 100, fixed: 0 },
          { upTo: 5_000, bps: 100, fixed: 0 },
        ]).success,
      ).toBe(false);
      expect(
        FeeTiersSchema.safeParse([
          { upTo: null, bps: 100, fixed: 0 },
          { upTo: 10_000, bps: 100, fixed: 0 },
        ]).success,
      ).toBe(false);
    });
  });
});

describe('FeeScheduleInputSchema', () => {
  const base = {
    stream: 'commission_gift' as const,
    effectiveDate: '2026-01-01T00:00:00.000Z',
    currency: 'USD',
  };

  it('pairs `tiered` with `tiers` and every other type with `value`', () => {
    expect(FeeScheduleInputSchema.safeParse({ ...base, feeType: 'pct', value: 250 }).success).toBe(
      true,
    );
    expect(FeeScheduleInputSchema.safeParse({ ...base, feeType: 'pct' }).success).toBe(false);
    expect(
      FeeScheduleInputSchema.safeParse({
        ...base,
        feeType: 'pct',
        value: 250,
        tiers: [{ upTo: null, bps: 100, fixed: 0 }],
      }).success,
    ).toBe(false);
    expect(
      FeeScheduleInputSchema.safeParse({
        ...base,
        feeType: 'tiered',
        tiers: [{ upTo: null, bps: 100, fixed: 0 }],
      }).success,
    ).toBe(true);
  });

  it('refuses `min` above `max` on the way in as well as clamping on the way out', () => {
    expect(
      FeeScheduleInputSchema.safeParse({ ...base, feeType: 'fixed', value: 1, min: 10, max: 5 })
        .success,
    ).toBe(false);
  });

  it('names every stream exactly once', () => {
    expect(new Set(FEE_STREAMS).size).toBe(FEE_STREAMS.length);
  });
});

describe('rankFeeCandidates', () => {
  const at = new Date('2026-06-01T00:00:00.000Z');
  const PARTNER = '00000000-0000-4000-8000-0000000000aa';
  const PLAN = '00000000-0000-4000-8000-0000000000bb';

  const global = row({ id: '00000000-0000-4000-8000-00000000000a' });
  const region = row({ id: '00000000-0000-4000-8000-00000000000b', region: 'US' });
  const plan = row({ id: '00000000-0000-4000-8000-00000000000c', planId: PLAN });
  const partner = row({ id: '00000000-0000-4000-8000-00000000000d', partnerId: PARTNER });

  it('orders partner > plan > region > global', () => {
    // PDD §13, verbatim.
    const ranked = rankFeeCandidates([global, region, plan, partner], {
      at,
      region: 'US',
      planId: PLAN,
      partnerId: PARTNER,
    });

    expect(ranked.map((entry) => entry.dimension)).toEqual(['partner', 'plan', 'region', 'global']);
  });

  it('competes a row on the most specific column it carries, not on a score', () => {
    // A row keyed on both a partner and a region is the *partner's* row. A
    // score would need a tie-break between "partner + region" and "plan +
    // region" that no document answers.
    const both = row({
      id: '00000000-0000-4000-8000-00000000000e',
      partnerId: PARTNER,
      region: 'US',
    });
    expect(feeDimensionOf(both)).toBe('partner');
    const ranked = rankFeeCandidates([plan, both], {
      at,
      region: 'US',
      planId: PLAN,
      partnerId: PARTNER,
    });
    expect(ranked[0]?.row.id).toBe(both.id);
  });

  it('does not match a dimension the context cannot answer', () => {
    // The rule `GeoEligibilityRegistry` and `FlagsService` both state. A row
    // aimed at Germany must not price a charge nobody could place.
    expect(feeRowApplies(region, { at })).toBe(false);
    expect(rankFeeCandidates([region, global], { at })).toHaveLength(1);
  });

  it('prefers the latest effective row within a rung and ignores future ones', () => {
    const january = row({
      id: '00000000-0000-4000-8000-000000000101',
      effectiveDate: '2026-01-01T00:00:00.000Z',
    });
    const march = row({
      id: '00000000-0000-4000-8000-000000000102',
      effectiveDate: '2026-03-01T00:00:00.000Z',
    });
    const july = row({
      id: '00000000-0000-4000-8000-000000000103',
      effectiveDate: '2026-07-01T00:00:00.000Z',
    });

    const ranked = rankFeeCandidates([january, march, july], { at });
    expect(ranked.map((entry) => entry.row.id)).toEqual([march.id, january.id]);
  });

  it('skips inactive rows', () => {
    expect(rankFeeCandidates([row({ active: false })], { at })).toHaveLength(0);
  });

  it('is deterministic when two rows tie on rung and instant', () => {
    const left = row({ id: '00000000-0000-4000-8000-000000000201' });
    const right = row({ id: '00000000-0000-4000-8000-000000000202' });
    const forwards = rankFeeCandidates([left, right], { at }).map((entry) => entry.row.id);
    const backwards = rankFeeCandidates([right, left], { at }).map((entry) => entry.row.id);
    expect(forwards).toEqual(backwards);
  });

  it('drops a rung an operator has removed from the configured order', () => {
    // How `commerce.fee_schedule_ref.resolution_order` disables a whole
    // dimension without deleting anybody's rows.
    const ranked = rankFeeCandidates([partner, global], { at, partnerId: PARTNER }, ['global']);
    expect(ranked.map((entry) => entry.dimension)).toEqual(['global']);
  });

  it('has a ranking for every catalogued dimension', () => {
    expect(FEE_DIMENSIONS).toEqual(['partner', 'plan', 'region', 'global']);
  });

  it('answers no fee, not an error, when nothing applies', () => {
    // `fee_schedule` ships empty. A platform with no monetization configured
    // must still be able to take a payment.
    expect(rankFeeCandidates([], { at })).toEqual([]);
    expect(resolveFeeMissing).toEqual({ feeAmount: 0, rawAmount: 0, clampedBy: null });
  });
});
