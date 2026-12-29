/**
 * Charging a reservation fee — the rules (TASK-330 · `RST-8`, PRD §12 q1518).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { configKey } from '../src/config-keys.js';
import { FEE_STREAMS } from '../src/fees.js';
import { TRANSACTION_TYPES } from '../src/commerce.js';
import { SALE_TRANSACTION_TYPES, STREAM_PAYER_AUDIENCES } from '../src/revenue-attribution.js';
import { FEE_STREAM_CATALOGUE } from '../src/revenue-streams.js';
import {
  RESERVATION_FEE_DECISIONS,
  RESERVATION_FEE_REFUND_REFUSALS,
  RESERVATION_FEE_REFUND_STATUSES,
  RESERVATION_FEE_REFUSALS,
  RESERVATION_FEE_STATUSES,
  ReservationFeeDecisionWriteSchema,
  ReservationFeeRefundWriteSchema,
  ReservationFeeRulesSchema,
  reservationFeeDeadline,
  reservationFeeRefundRefusal,
  reservationFeeRefusal,
  reservationFeeSettled,
} from '../src/reservation-fees.js';

const CLOSED = new Date('2026-12-01T20:00:00Z');
const RULES = { windowDays: 14 };
const DAY_MS = 86_400_000;

function ask(over: Partial<Parameters<typeof reservationFeeRefusal>[0]> = {}) {
  return reservationFeeRefusal({
    feeDueMinor: 2_500,
    closedAt: CLOSED,
    now: new Date(CLOSED.getTime() + DAY_MS),
    rules: RULES,
    settled: false,
    hasCard: true,
    ...over,
  });
}

describe('whether a reservation fee may be decided', () => {
  it('names the first rule that refuses, in a fixed order', () => {
    expect(ask()).toBeNull();
    expect(ask({ feeDueMinor: 0 })).toBe('nothing_due');
    expect(ask({ settled: true })).toBe('already_decided');
    expect(ask({ rules: null })).toBe('not_open');
    expect(ask({ now: new Date(CLOSED.getTime() + 14 * DAY_MS + 1) })).toBe('window_closed');
    expect(ask({ closedAt: null })).toBe('window_closed');
    // Nothing due is said first, whatever else is true.
    expect(ask({ feeDueMinor: 0, settled: true, rules: null })).toBe('nothing_due');
  });

  it('charges only the card the table was held with, and never more than the policy fixed', () => {
    expect(ask({ decision: 'charge', hasCard: false })).toBe('no_card');
    expect(ask({ decision: 'charge', amountMinor: 2_501 })).toBe('too_much');
    expect(ask({ decision: 'charge', amountMinor: 2_500 })).toBeNull();
    expect(ask({ decision: 'charge', amountMinor: 1 })).toBeNull();
  });

  it('lets a fee be waived with no card, but not past the window or twice', () => {
    expect(ask({ decision: 'waive', hasCard: false })).toBeNull();
    expect(ask({ decision: 'waive', settled: true })).toBe('already_decided');
    expect(ask({ decision: 'waive', now: new Date(CLOSED.getTime() + 15 * DAY_MS) })).toBe(
      'window_closed',
    );
  });

  it('is open exactly from the reservation’s end to the deadline it states', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 180 }),
        fc.integer({ min: 0, max: 400 * DAY_MS }),
        (windowDays, elapsed) => {
          const rules = { windowDays };
          const now = new Date(CLOSED.getTime() + elapsed);
          const deadline = reservationFeeDeadline(CLOSED, rules);
          expect(deadline?.getTime()).toBe(CLOSED.getTime() + windowDays * DAY_MS);
          expect(ask({ rules, now, decision: 'waive' }) === null).toBe(
            now.getTime() <= (deadline?.getTime() ?? 0),
          );
        },
      ),
    );
    expect(reservationFeeDeadline(CLOSED, null)).toBeNull();
    expect(reservationFeeDeadline(null, RULES)).toBeNull();
  });

  it('never charges above the fee due, whatever is asked', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 2_000_000 }),
        (due, amount) => {
          const refusal = ask({ feeDueMinor: due, decision: 'charge', amountMinor: amount });
          expect(refusal === null).toBe(amount <= due);
        },
      ),
    );
  });
});

describe('a decision', () => {
  it('needs a reason, for a waiver too, and a waiver names no amount', () => {
    expect(
      ReservationFeeDecisionWriteSchema.safeParse({
        decision: 'charge',
        reason: 'No call, no show.',
      }).success,
    ).toBe(true);
    expect(ReservationFeeDecisionWriteSchema.safeParse({ decision: 'waive' }).success).toBe(false);
    expect(
      ReservationFeeDecisionWriteSchema.safeParse({ decision: 'waive', reason: '  ' }).success,
    ).toBe(false);
    expect(
      ReservationFeeDecisionWriteSchema.safeParse({
        decision: 'waive',
        reason: 'Their flight was cancelled.',
        amountMinor: 500,
      }).success,
    ).toBe(false);
    expect(
      ReservationFeeDecisionWriteSchema.safeParse({
        decision: 'charge',
        reason: 'Half, as agreed on the phone.',
        amountMinor: 0,
      }).success,
    ).toBe(false);
  });

  it('stands once charged, in flight or waived; a failed charge leaves the fee open', () => {
    expect(reservationFeeSettled([])).toBe(false);
    expect(reservationFeeSettled(['failed', 'failed'])).toBe(false);
    for (const status of ['succeeded', 'pending', 'waived'] as const) {
      expect(reservationFeeSettled(['failed', status])).toBe(true);
    }
  });
});

describe('the catalogue', () => {
  it('has a stream and a ledger type of its own, paid by the guest and named by no MON line', () => {
    expect(FEE_STREAMS).toContain('reservation_fee');
    expect(TRANSACTION_TYPES).toContain('reservation_fee');
    expect(SALE_TRANSACTION_TYPES).toContain('reservation_fee');
    expect(STREAM_PAYER_AUDIENCES.reservation_fee).toEqual(['consumer']);
    expect(FEE_STREAM_CATALOGUE.reservation_fee).toEqual({ wave: null, named: null });
  });

  it('ships closed: no window until the owner writes one, and a refusal for every way it can be', () => {
    expect(configKey('reservation.fee_charge_rules')?.default).toBeUndefined();
    expect(ReservationFeeRulesSchema.safeParse({ windowDays: 0 }).success).toBe(false);
    expect(new Set(RESERVATION_FEE_REFUSALS).size).toBe(RESERVATION_FEE_REFUSALS.length);
  });
});

describe('refunding a charged fee', () => {
  const charged = { decision: 'charge', status: 'succeeded', refund: null } as const;

  it('is open only for a charge that succeeded and has no refund standing', () => {
    expect(reservationFeeRefundRefusal(charged)).toBeNull();
    // A refund that could not be made is kept, and leaves the fee open to another try.
    expect(reservationFeeRefundRefusal({ ...charged, refund: { status: 'failed' } })).toBeNull();
  });

  it('says why not, for every other state a fee can be in', () => {
    expect(reservationFeeRefundRefusal(null)).toBe('not_charged');
    expect(reservationFeeRefundRefusal({ ...charged, status: 'failed' })).toBe('not_charged');
    expect(reservationFeeRefundRefusal({ ...charged, status: 'pending' })).toBe('not_settled');
    expect(reservationFeeRefundRefusal({ decision: 'waive', status: 'waived', refund: null })).toBe(
      'waived',
    );
    for (const status of ['succeeded', 'pending'] as const) {
      expect(reservationFeeRefundRefusal({ ...charged, refund: { status } })).toBe(
        'already_refunded',
      );
    }
  });

  it('answers every decision, status and refund a row can hold, and opens exactly one shape', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...RESERVATION_FEE_DECISIONS),
        fc.constantFrom(...RESERVATION_FEE_STATUSES),
        fc.constantFrom(null, ...RESERVATION_FEE_REFUND_STATUSES),
        (decision, status, refund) => {
          const refusal = reservationFeeRefundRefusal({
            decision,
            status,
            refund: refund === null ? null : { status: refund },
          });
          const open =
            decision === 'charge' &&
            status === 'succeeded' &&
            (refund === null || refund === 'failed');
          expect(refusal === null).toBe(open);
          if (refusal !== null) expect(RESERVATION_FEE_REFUND_REFUSALS).toContain(refusal);
        },
      ),
    );
  });

  it('takes a reason and nothing else: there is no amount to name', () => {
    expect(
      ReservationFeeRefundWriteSchema.safeParse({ reason: 'Charged by mistake.' }).success,
    ).toBe(true);
    expect(ReservationFeeRefundWriteSchema.safeParse({ reason: 'x' }).success).toBe(false);
    expect(
      ReservationFeeRefundWriteSchema.safeParse({ reason: 'Half back.', amountMinor: 500 }).success,
    ).toBe(false);
    expect(new Set(RESERVATION_FEE_REFUND_REFUSALS).size).toBe(
      RESERVATION_FEE_REFUND_REFUSALS.length,
    );
  });
});
