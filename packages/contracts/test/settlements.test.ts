/**
 * Settlements as data and pure functions (P77 · `CS-8`, `PAY-3`; ADR-085): the
 * two machines, the charge time, the money arithmetic and the invariants the
 * integration suite runs over real rows.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CONFIG_KEYS,
  OPEN_SETTLEMENT_STATUSES,
  PayIntentRequestSchema,
  SETTLEMENT_CHARGE_STATUSES,
  SETTLEMENT_CHARGE_TRANSITIONS,
  SETTLEMENT_STATUSES,
  SETTLEMENT_TRANSITIONS,
  SettlementHoursSchema,
  allocateByWeight,
  cancellationRefunds,
  canTransitionSettlement,
  canTransitionSettlementCharge,
  depositFor,
  isOpenSettlementCharge,
  settlementActions,
  settlementChargeAmounts,
  settlementChargeDueAt,
  settlementPayoutDueAt,
  settlementPayoutFor,
  settlementViolations,
  type SettlementChargeFacts,
  type SettlementFacts,
  type Transaction,
} from '../src/index.js';

const HOUR = 3_600_000;

describe('the settlement machine', () => {
  it('is total over its statuses and closes nothing it cannot reach', () => {
    for (const status of SETTLEMENT_STATUSES) {
      expect(SETTLEMENT_TRANSITIONS[status]).toBeDefined();
      for (const to of SETTLEMENT_TRANSITIONS[status]) expect(SETTLEMENT_STATUSES).toContain(to);
    }
  });

  it('never leaves a closed settlement', () => {
    for (const closed of ['paid_out', 'refunded', 'cancelled', 'not_required'] as const) {
      expect(SETTLEMENT_TRANSITIONS[closed]).toEqual([]);
      expect(OPEN_SETTLEMENT_STATUSES).not.toContain(closed);
    }
  });

  it('pays out only from collected or a released hold', () => {
    const into = SETTLEMENT_STATUSES.filter((from) => canTransitionSettlement(from, 'paid_out'));
    expect(into.toSorted()).toEqual(['collected', 'on_hold']);
  });
});

describe('the charge machine', () => {
  it('is total, and a paid charge is only ever reversed, refunded or disputed', () => {
    for (const status of SETTLEMENT_CHARGE_STATUSES) {
      expect(SETTLEMENT_CHARGE_TRANSITIONS[status]).toBeDefined();
    }
    expect(SETTLEMENT_CHARGE_TRANSITIONS.paid.toSorted()).toEqual([
      'disputed',
      'partially_refunded',
      'refunded',
    ]);
  });

  it('lets a won dispute stand the charge again, and a lost one end it', () => {
    expect(canTransitionSettlementCharge('disputed', 'paid')).toBe(true);
    expect(canTransitionSettlementCharge('disputed', 'charged_back')).toBe(true);
    expect(canTransitionSettlementCharge('charged_back', 'paid')).toBe(false);
  });

  it('calls a charge open until it is paid, unpaid or cancelled', () => {
    expect(isOpenSettlementCharge('action_required')).toBe(true);
    expect(isOpenSettlementCharge('unpaid')).toBe(false);
    expect(isOpenSettlementCharge('paid')).toBe(false);
  });
});

describe('settlementChargeAmounts', () => {
  it('charges the RPS loser 100% and the winner nothing', () => {
    expect(
      settlementChargeAmounts(4_999, [
        { key: 'organizer', pct: 0 },
        { key: 'p1', pct: 100 },
      ]),
    ).toEqual([{ key: 'p1', pct: 100, amount: 4_999 }]);
  });

  it('sums to the total to the cent, for any split', () => {
    const split = fc
      .array(fc.integer({ min: 0, max: 10 }), { minLength: 1, maxLength: 12 })
      .filter((tens) => tens.reduce((a, b) => a + b, 0) === 10);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50_000_000 }), split, (total, tens) => {
        const charges = settlementChargeAmounts(
          total,
          tens.map((ten, index) => ({ key: String(index), pct: ten * 10 })),
        );
        expect(charges.reduce((acc, charge) => acc + charge.amount, 0)).toBe(total);
        for (const charge of charges) expect(charge.amount).toBeGreaterThan(0);
      }),
    );
  });

  it('refuses percentages that do not sum to 100', () => {
    expect(() => settlementChargeAmounts(100, [{ key: 'a', pct: 60 }])).toThrow(RangeError);
  });
});

describe('settlementChargeDueAt (PDD §21 event.charge_at)', () => {
  const confirmedAt = new Date('2026-10-01T10:00:00Z');
  const startsAt = new Date('2026-10-05T19:00:00Z');
  const endsAt = new Date('2026-10-05T21:00:00Z');

  it('charges at confirmation, a day before, or at the end', () => {
    const timing = { confirmedAt, startsAt, endsAt };
    expect(settlementChargeDueAt('on_confirm', timing)).toEqual(confirmedAt);
    expect(settlementChargeDueAt('T-24h', timing)).toEqual(
      new Date(startsAt.getTime() - 24 * HOUR),
    );
    expect(settlementChargeDueAt('after_event', timing)).toEqual(endsAt);
  });

  it('never charges before the event was confirmed', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('on_confirm', 'T-24h', 'after_event' as const),
        fc.integer({ min: -72, max: 72 }),
        (policy, offsetHours) => {
          const start = new Date(confirmedAt.getTime() + offsetHours * HOUR);
          const due = settlementChargeDueAt(policy, {
            confirmedAt,
            startsAt: start,
            endsAt: new Date(start.getTime() + 2 * HOUR),
          });
          expect(due.getTime()).toBeGreaterThanOrEqual(confirmedAt.getTime());
        },
      ),
    );
  });

  it('falls back to the start, then to confirmation, when an event has no end', () => {
    expect(settlementChargeDueAt('after_event', { confirmedAt, startsAt, endsAt: null })).toEqual(
      startsAt,
    );
    expect(settlementChargeDueAt('T-24h', { confirmedAt, startsAt: null, endsAt: null })).toEqual(
      confirmedAt,
    );
  });

  it('pays out at the end, never before the charges', () => {
    const timing = { confirmedAt, startsAt, endsAt };
    expect(settlementPayoutDueAt(timing, confirmedAt)).toEqual(endsAt);
    const late = new Date(endsAt.getTime() + HOUR);
    expect(settlementPayoutDueAt(timing, late)).toEqual(late);
  });
});

describe('money', () => {
  it('rounds a deposit down and ignores none', () => {
    expect(depositFor(10_001, 20)).toBe(2_000);
    expect(depositFor(10_000, null)).toBe(0);
    expect(depositFor(10_000, 0)).toBe(0);
  });

  it('allocates by weight exactly', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 1, maxLength: 10 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (weights, fraction) => {
          const sum = weights.reduce((a, b) => a + b, 0);
          const total = Math.floor(sum * fraction);
          const parts = allocateByWeight(total, weights);
          expect(parts.reduce((a, b) => a + b, 0)).toBe(sum === 0 ? 0 : total);
          parts.forEach((part, index) => expect(part).toBeLessThanOrEqual(weights[index] ?? 0));
        },
      ),
    );
  });

  it('refunds everything, or everything but the deposit, on a cancellation', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 200_000 }),
        fc.boolean(),
        (paid, deposit, retain) => {
          const collected = paid.reduce((a, b) => a + b, 0);
          const { refunds, retained } = cancellationRefunds(paid, deposit, retain);
          expect(retained).toBe(retain ? Math.min(deposit, collected) : 0);
          expect(refunds.reduce((a, b) => a + b, 0) + retained).toBe(collected);
          refunds.forEach((refund, index) => {
            expect(refund).toBeGreaterThanOrEqual(0);
            expect(refund).toBeLessThanOrEqual(paid[index] ?? 0);
          });
        },
      ),
    );
  });

  it('pays the venue what was collected less both commissions, never below zero', () => {
    expect(
      settlementPayoutFor({ collected: 10_000, chargeFees: 500, venueCommission: 950 }),
    ).toEqual({ gross: 9_500, fee: 950, transfer: 8_550 });
    expect(settlementPayoutFor({ collected: 100, chargeFees: 500, venueCommission: 50 })).toEqual({
      gross: 0,
      fee: 0,
      transfer: 0,
    });
  });
});

/** One succeeded ledger row, keyed by its id. */
const row = (id: string, type: Transaction['type'], amount: number) =>
  [
    id,
    { id, type, amount, feeAmount: 0, status: 'succeeded' as const, refundedAmount: 0 },
  ] as const;

describe('settlementViolations', () => {
  const settlement: SettlementFacts = {
    id: 's',
    status: 'paid_out',
    totalAmount: 5_000,
    holdReason: null,
    payoutStatus: 'paid',
    payoutTransactionId: 'pay',
    retainedAmount: 0,
  };
  const charge: SettlementChargeFacts = {
    id: 'c',
    status: 'paid',
    amount: 5_000,
    feeAmount: 250,
    refundedAmount: 0,
    transactionId: 'tx',
  };
  it('finds nothing wrong with a settled date', () => {
    const ledger = new Map([row('tx', 'settlement', 5_000), row('pay', 'payout', 4_750)]);
    expect(settlementViolations(settlement, [charge], ledger)).toEqual([]);
  });

  it('names a paid charge with no money behind it and a payout larger than the pot', () => {
    const ledger = new Map([row('pay', 'payout', 6_000)]);
    const rules = settlementViolations(settlement, [charge], ledger).map((v) => v.rule);
    expect(rules).toContain('paid_charge_has_ledger_row');
    expect(rules).toContain('payout_within_collected');
  });

  it('names a hold with no reason', () => {
    const rules = settlementViolations(
      { ...settlement, status: 'on_hold', payoutStatus: 'none', payoutTransactionId: null },
      [charge],
      new Map([row('tx', 'settlement', 5_000)]),
    ).map((v) => v.rule);
    expect(rules).toEqual(['hold_reason_iff_on_hold']);
  });
});

describe('the console actions', () => {
  it('offers release only for a hold without an open dispute', () => {
    const base = {
      status: 'on_hold' as const,
      holdReason: 'dispute' as const,
      payoutStatus: 'none' as const,
      paidCharges: 1,
      openCharges: 0,
    };
    expect(settlementActions({ ...base, openDisputes: 1 }).releaseHold).toBe(false);
    expect(settlementActions({ ...base, openDisputes: 0 }).releaseHold).toBe(true);
    expect(settlementActions({ ...base, openDisputes: 1 }).refund).toBe(false);
  });
});

describe('the wire and the rules', () => {
  it('takes a pay token only in its minted shape', () => {
    expect(PayIntentRequestSchema.safeParse({ token: 'a'.repeat(43) }).success).toBe(true);
    expect(PayIntentRequestSchema.safeParse({ token: 'a'.repeat(42) }).success).toBe(false);
    expect(PayIntentRequestSchema.safeParse({ token: 'a'.repeat(43), extra: 1 }).success).toBe(
      false,
    );
  });

  it('keeps the reminder and retry schedules inside the payment window', () => {
    const byKey = new Map<string, unknown>(CONFIG_KEYS.map((key) => [key.key, key.default]));
    const window = byKey.get('settlement.payment_window_hours') as number;
    for (const key of [
      'settlement.payment_reminder_hours',
      'settlement.retry_schedule_hours',
    ] as const) {
      const hours = byKey.get(key) as number[];
      expect(SettlementHoursSchema.safeParse(hours).success).toBe(true);
      expect(Math.max(...hours)).toBeLessThan(window);
    }
    expect(byKey.get('event.charge_at')).toBe('on_confirm');
  });
});
