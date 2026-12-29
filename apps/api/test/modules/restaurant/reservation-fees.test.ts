/**
 * A venue charging or waiving a reservation fee (TASK-330 · `RST-8`, PRD §12
 * q1518).
 *
 * The rules themselves are contracts functions with their own tests. Here: the
 * order things happen in — the decision is written before the card is touched,
 * the venue is paid only after the charge succeeded — and what each failure
 * leaves behind. The CHECKs and the "one standing answer" index run against
 * PostgreSQL through the all-migrations suites.
 */

import { describe, expect, it, vi } from 'vitest';

import { ReservationFeeService } from '../../../src/modules/restaurant/reservation-fees/reservation-fee.service.js';
import type {
  NewReservationFeeCharge,
  NewReservationFeeRefund,
  ReservationFeeChargeRow,
  ReservationFeeRefundRow,
} from '../../../src/modules/restaurant/reservation-fees/reservation-fee.store.js';
import { RestaurantRejectedError } from '../../../src/modules/restaurant/restaurant.errors.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const RESERVATION = '22222222-2222-4222-8222-222222222222';
const GUEST = '33333333-3333-4333-8333-333333333333';
const CARD = '44444444-4444-4444-8444-444444444444';
const HOST = '55555555-5555-4555-8555-555555555555';
const FEE_ROW = '66666666-6666-4666-8666-666666666666';
const CLOSED = new Date('2026-12-01T20:00:00Z');
const NOW = new Date('2026-12-03T10:00:00Z');

async function refusal(work: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await work;
  } catch (error) {
    if (error instanceof RestaurantRejectedError) return { reason: error.reason, ...error.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

function build(
  options: {
    reservation?: Record<string, unknown>;
    rules?: { windowDays: number } | null;
    priced?: boolean;
    payable?: boolean;
    charge?: { status: 'succeeded' | 'pending' | 'failed' | 'no_method'; code?: string };
    paid?: boolean;
    settle?: 'succeeded' | 'pending' | 'failed';
    /** What commerce answers a refund; `'throw'` is a fault nobody named. */
    refund?:
      | { status: 'refunded'; refundTransactionId: string | null }
      | { status: 'failed'; code: string }
      | 'throw';
  } = {},
) {
  const order: string[] = [];
  const reservation = {
    id: RESERVATION,
    businessId: BUSINESS,
    userId: GUEST,
    cardMethodId: CARD,
    feeDueMinor: 2_500,
    feeCurrency: 'GBP',
    closedAt: CLOSED,
    ...options.reservation,
  };
  const rows: ReservationFeeChargeRow[] = [];
  const refunds: ReservationFeeRefundRow[] = [];
  let sequence = 0;
  let refundSequence = 0;
  // Replaceable, so a test can let a refund that threw answer on its next try.
  const answers = { refund: options.refund };

  const reservations = {
    findReservation: async (id: string) => (id === RESERVATION ? reservation : null),
    lockReservation: async (id: string) => (id === RESERVATION ? reservation : null),
    transaction: async <T>(work: (manager: object) => Promise<T>): Promise<T> => {
      const before = rows.length;
      const refundsBefore = refunds.length;
      try {
        const result = await work({});
        order.push('commit');
        return result;
      } catch (error) {
        rows.length = before;
        refunds.length = refundsBefore;
        throw error;
      }
    },
  };
  const store = {
    listFor: async () => rows.toReversed(),
    insert: async (input: NewReservationFeeCharge) => {
      sequence += 1;
      const row = {
        id: `fee-${String(sequence)}`,
        transactionId: null,
        payoutTransactionId: null,
        paidOutAt: null,
        failureCode: null,
        createdAt: new Date(NOW.getTime() + sequence),
        ...input,
      } as ReservationFeeChargeRow;
      rows.push(row);
      order.push(`decision:${input.status}`);
      return row;
    },
    settle: async (
      id: string,
      patch: {
        status: ReservationFeeChargeRow['status'];
        transactionId: string | null;
        failureCode: string | null;
      },
    ) => {
      const index = rows.findIndex((row) => row.id === id);
      const current = rows[index];
      if (current === undefined) return null;
      const next = {
        ...current,
        status: patch.status,
        transactionId: patch.transactionId ?? current.transactionId,
        failureCode: patch.failureCode,
      };
      rows[index] = next;
      return next;
    },
    recordPayout: async (id: string, payoutTransactionId: string | null, paid: boolean) => {
      const index = rows.findIndex((row) => row.id === id);
      const current = rows[index];
      if (current === undefined) return;
      rows[index] = {
        ...current,
        payoutTransactionId: payoutTransactionId ?? current.payoutTransactionId,
        paidOutAt: paid ? NOW : current.paidOutAt,
      };
    },
    listRefundsFor: async () => refunds.toReversed(),
    insertRefund: async (input: NewReservationFeeRefund) => {
      refundSequence += 1;
      const row: ReservationFeeRefundRow = {
        id: `refund-${String(refundSequence)}`,
        status: 'pending',
        refundTransactionId: null,
        failureCode: null,
        createdAt: new Date(NOW.getTime() + 1_000 + refundSequence),
        ...input,
      };
      refunds.push(row);
      order.push('refund:pending');
      return row;
    },
    settleRefund: async (
      id: string,
      patch: {
        status: ReservationFeeRefundRow['status'];
        refundTransactionId: string | null;
        failureCode: string | null;
      },
    ) => {
      const index = refunds.findIndex((row) => row.id === id);
      const current = refunds[index];
      if (current === undefined || current.status !== 'pending') return null;
      const next = {
        ...current,
        status: patch.status,
        refundTransactionId: patch.refundTransactionId ?? current.refundTransactionId,
        failureCode: patch.failureCode,
      };
      refunds[index] = next;
      return next;
    },
  };
  const billing = {
    payable: vi.fn(async () => options.payable ?? true),
    charge: vi.fn(async (_request: Record<string, unknown>) => {
      order.push('charge');
      const outcome = options.charge ?? { status: 'succeeded' as const };
      return { transactionId: outcome.status === 'no_method' ? null : 'tx-1', ...outcome };
    }),
    settle: vi.fn(async () => options.settle ?? 'pending'),
    payOut: vi.fn(async (_request: Record<string, unknown>) => {
      order.push('payout');
      return { payoutTransactionId: 'tx-payout', paid: options.paid ?? true };
    }),
    refund: vi.fn(async (_request: Record<string, unknown>) => {
      order.push('refund');
      if (answers.refund === 'throw') throw new Error('The provider did not answer.');
      return answers.refund ?? { status: 'refunded' as const, refundTransactionId: 'tx-refund' };
    }),
  };
  const audit = { records: [] as Record<string, unknown>[] };
  const service = new ReservationFeeService(
    reservations as never,
    store as never,
    { facts: async () => ({ country: 'GB' }) } as never,
    {
      get: async () => {
        if (options.rules === null) throw new Error('unset');
        return options.rules ?? { windowDays: 14 };
      },
    } as never,
    { record: async (record: Record<string, unknown>) => void audit.records.push(record) } as never,
    billing as never,
    {
      resolveFee: async (_key: unknown, amount: number) =>
        options.priced === false
          ? { feeAmount: 0, row: null }
          : { feeAmount: Math.floor(amount / 10), row: { id: FEE_ROW } },
    } as never,
  );
  const decide = (input: Record<string, unknown>) =>
    service.decide(BUSINESS, RESERVATION, input as never, HOST, NOW);
  const refund = (input: Record<string, unknown> = { reason: 'Charged by mistake.' }) =>
    service.refund(BUSINESS, RESERVATION, input as never, HOST, NOW);
  return { service, rows, refunds, order, billing, audit, decide, refund, answers };
}

describe('charging a fee', () => {
  it('writes the decision, then charges the held card, then pays the venue its share', async () => {
    const h = build();
    const view = await h.decide({ decision: 'charge', reason: 'No call, no show.' });

    expect(h.order).toEqual(['decision:pending', 'commit', 'charge', 'payout']);
    expect(h.billing.charge).toHaveBeenCalledWith({
      reservationId: RESERVATION,
      businessId: BUSINESS,
      payerUserId: GUEST,
      cardMethodId: CARD,
      amount: 2_500,
      feeAmount: 250,
      feeScheduleId: FEE_ROW,
      currency: 'GBP',
      region: 'GB',
      idempotencyKey: 'reservation-fee:fee-1',
    });
    // The payout is told the charge's ledger row, so it can say which charge it paid (TASK-340).
    expect(h.billing.payOut).toHaveBeenCalledWith(
      expect.objectContaining({
        chargeId: 'fee-1',
        chargeTransactionId: 'tx-1',
        amount: 2_500,
        feeAmount: 250,
      }),
    );
    expect(view.decisions[0]).toMatchObject({
      decision: 'charge',
      status: 'succeeded',
      amountMinor: 2_500,
      platformFeeMinor: 250,
      decidedBy: HOST,
      paidOut: true,
    });
    expect(view.refusal).toBe('already_decided');
    expect(h.audit.records[0]).toMatchObject({
      actorId: HOST,
      action: 'reservation.fee_charge',
      entityId: RESERVATION,
    });
  });

  it('charges part of the fee when asked, and never more than the policy fixed', async () => {
    const h = build();
    await h.decide({ decision: 'charge', amountMinor: 1_000, reason: 'Half, as agreed.' });
    expect(h.billing.charge).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 1_000, feeAmount: 100 }),
    );

    const over = build();
    expect(
      await refusal(over.decide({ decision: 'charge', amountMinor: 2_501, reason: 'Too much.' })),
    ).toMatchObject({ refusal: 'too_much' });
    expect(over.billing.charge).not.toHaveBeenCalled();
    expect(over.rows).toEqual([]);
  });

  it('leaves the fee open when the card is declined, and pays nobody', async () => {
    const h = build({ charge: { status: 'failed', code: 'card_declined' } });
    const view = await h.decide({ decision: 'charge', reason: 'No call, no show.' });

    expect(view.decisions[0]).toMatchObject({ status: 'failed', failureCode: 'card_declined' });
    expect(h.billing.payOut).not.toHaveBeenCalled();
    // The fee can be decided again: a failed charge is not the reservation's answer.
    expect(view.refusal).toBeNull();
    await expect(
      h.decide({ decision: 'waive', reason: 'Card was declined; let it go.' }),
    ).resolves.toBeDefined();
  });

  it('records a card that is gone as a failure, not as a charge to another card', async () => {
    const h = build({ charge: { status: 'no_method' } });
    const view = await h.decide({ decision: 'charge', reason: 'No call, no show.' });
    expect(view.decisions[0]).toMatchObject({ status: 'failed', failureCode: 'no_method' });
  });

  it('refuses before any card is touched: no price, a venue that cannot be paid, no card, twice', async () => {
    const unpriced = build({ priced: false });
    expect(
      await refusal(unpriced.decide({ decision: 'charge', reason: 'No show.' })),
    ).toMatchObject({ refusal: 'not_priced' });
    const unpayable = build({ payable: false });
    expect(
      await refusal(unpayable.decide({ decision: 'charge', reason: 'No show.' })),
    ).toMatchObject({ refusal: 'venue_not_payable' });
    const walkIn = build({ reservation: { cardMethodId: null } });
    expect(await refusal(walkIn.decide({ decision: 'charge', reason: 'No show.' }))).toMatchObject({
      refusal: 'no_card',
    });
    for (const h of [unpriced, unpayable, walkIn]) {
      expect(h.billing.charge).not.toHaveBeenCalled();
      expect(h.rows).toEqual([]);
    }

    const twice = build();
    await twice.decide({ decision: 'charge', reason: 'No show.' });
    expect(await refusal(twice.decide({ decision: 'charge', reason: 'Again.' }))).toMatchObject({
      refusal: 'already_decided',
    });
    expect(twice.billing.charge).toHaveBeenCalledOnce();
  });

  it('charges nothing after the window, and nothing until a window is set', async () => {
    const late = build({ reservation: { closedAt: new Date('2026-11-01T20:00:00Z') } });
    expect(await refusal(late.decide({ decision: 'charge', reason: 'No show.' }))).toMatchObject({
      refusal: 'window_closed',
    });
    const unset = build({ rules: null });
    expect(await refusal(unset.decide({ decision: 'charge', reason: 'No show.' }))).toMatchObject({
      refusal: 'not_open',
    });
    expect((await unset.service.view(BUSINESS, RESERVATION, NOW)).refusal).toBe('not_open');
    expect(late.billing.charge).not.toHaveBeenCalled();
  });
});

describe('waiving a fee', () => {
  it('moves no money, asks no price and no payout account, and stands as the answer', async () => {
    const h = build({ priced: false, payable: false, reservation: { cardMethodId: null } });
    const view = await h.decide({ decision: 'waive', reason: 'Their flight was cancelled.' });

    expect(h.order).toEqual(['decision:waived', 'commit']);
    expect(h.billing.charge).not.toHaveBeenCalled();
    expect(h.billing.payOut).not.toHaveBeenCalled();
    expect(h.billing.payable).not.toHaveBeenCalled();
    expect(view.decisions[0]).toMatchObject({
      decision: 'waive',
      status: 'waived',
      amountMinor: 0,
      platformFeeMinor: 0,
      reason: 'Their flight was cancelled.',
    });
    expect(view.refusal).toBe('already_decided');
    expect(h.audit.records[0]).toMatchObject({ action: 'reservation.fee_waive' });
  });
});

describe('reading a fee', () => {
  it('says what is due, until when, and is another venue’s 404', async () => {
    const h = build();
    expect(await h.service.view(BUSINESS, RESERVATION, NOW)).toEqual({
      dueMinor: 2_500,
      currency: 'GBP',
      hasCard: true,
      decideBy: new Date(CLOSED.getTime() + 14 * 86_400_000).toISOString(),
      refusal: null,
      decisions: [],
    });
    expect(
      await refusal(h.service.view('99999999-9999-4999-8999-999999999999', RESERVATION, NOW)),
    ).toMatchObject({ reason: 'not_found' });
  });

  it('asks the bank about a charge it had not answered, and then pays the venue', async () => {
    const h = build({ charge: { status: 'pending' }, settle: 'succeeded' });
    const first = await h.decide({ decision: 'charge', reason: 'No call, no show.' });
    // `decide` ends with a read, which already settled it.
    expect(first.decisions[0]).toMatchObject({ status: 'succeeded', paidOut: true });
    expect(h.billing.settle).toHaveBeenCalledWith('tx-1');
    expect(h.order).toEqual(['decision:pending', 'commit', 'charge', 'payout']);
  });

  it('tries the venue’s share again when the transfer could not be made', async () => {
    const h = build({ paid: false });
    const view = await h.decide({ decision: 'charge', reason: 'No call, no show.' });
    expect(view.decisions[0]).toMatchObject({ status: 'succeeded', paidOut: false });
    // Once at the charge, once more at the read that followed.
    expect(h.billing.payOut).toHaveBeenCalledTimes(2);
  });
});

describe('refunding a charged fee', () => {
  it('writes the refund, commits, then gives the whole charge back through commerce', async () => {
    const h = build();
    await h.decide({ decision: 'charge', amountMinor: 1_000, reason: 'Half, as agreed.' });
    h.order.length = 0;
    const view = await h.refund({ reason: 'Charged by mistake.' });

    expect(h.order).toEqual(['refund:pending', 'commit', 'refund']);
    // No amount travels: commerce refunds what is left of the charge, which is all of it.
    expect(h.billing.refund).toHaveBeenCalledWith({
      transactionId: 'tx-1',
      actorId: HOST,
      reservationId: RESERVATION,
      chargeId: 'fee-1',
      idempotencyKey: 'reservation-fee-refund:refund-1',
    });
    expect(view.decisions[0]).toMatchObject({
      status: 'succeeded',
      amountMinor: 1_000,
      refund: {
        id: 'refund-1',
        status: 'succeeded',
        amountMinor: 1_000,
        reason: 'Charged by mistake.',
        refundedBy: HOST,
        failureCode: null,
      },
    });
    expect(h.refunds[0]).toMatchObject({ refundTransactionId: 'tx-refund' });
    // Still the reservation's answer: a refunded fee is not charged again.
    expect(view.refusal).toBe('already_decided');
    expect(h.audit.records.at(-1)).toMatchObject({
      actorId: HOST,
      action: 'reservation.fee_refund',
      entityId: RESERVATION,
      after: { refundId: 'refund-1', decisionId: 'fee-1', amountMinor: 1_000 },
    });
  });

  it('refunds once: a second press is refused and commerce is not asked again', async () => {
    const h = build();
    await h.decide({ decision: 'charge', reason: 'No show.' });
    await h.refund();
    expect(await refusal(h.refund({ reason: 'Again.' }))).toMatchObject({
      reason: 'invalid_transition',
      refusal: 'already_refunded',
    });
    expect(h.billing.refund).toHaveBeenCalledOnce();
    expect(h.refunds).toHaveLength(1);
  });

  it('says why a fee that was waived, never charged, declined or not settled cannot be refunded', async () => {
    const none = build();
    expect(await refusal(none.refund())).toMatchObject({ refusal: 'not_charged' });

    const waived = build();
    await waived.decide({ decision: 'waive', reason: 'Flight cancelled.' });
    expect(await refusal(waived.refund())).toMatchObject({ refusal: 'waived' });

    const declined = build({ charge: { status: 'failed', code: 'card_declined' } });
    await declined.decide({ decision: 'charge', reason: 'No show.' });
    expect(await refusal(declined.refund())).toMatchObject({ refusal: 'not_charged' });

    const unsettled = build({ charge: { status: 'pending' } });
    await unsettled.decide({ decision: 'charge', reason: 'No show.' });
    expect(await refusal(unsettled.refund())).toMatchObject({ refusal: 'not_settled' });

    for (const h of [none, waived, declined, unsettled]) {
      expect(h.billing.refund).not.toHaveBeenCalled();
      expect(h.refunds).toEqual([]);
      expect(h.audit.records.some((record) => record['action'] === 'reservation.fee_refund')).toBe(
        false,
      );
    }
  });

  it('is another venue’s 404', async () => {
    const h = build();
    await h.decide({ decision: 'charge', reason: 'No show.' });
    expect(
      await refusal(
        h.service.refund(
          '99999999-9999-4999-8999-999999999999',
          RESERVATION,
          { reason: 'Charged by mistake.' },
          HOST,
          NOW,
        ),
      ),
    ).toMatchObject({ reason: 'not_found' });
    expect(h.billing.refund).not.toHaveBeenCalled();
  });

  it('keeps a refund commerce refused as failed, and lets it be asked again', async () => {
    const h = build({ refund: { status: 'failed', code: 'not_configured' } });
    await h.decide({ decision: 'charge', reason: 'No show.' });
    const first = await h.refund();
    expect(first.decisions[0]?.refund).toMatchObject({
      status: 'failed',
      failureCode: 'not_configured',
    });

    h.answers.refund = { status: 'refunded', refundTransactionId: 'tx-refund' };
    const second = await h.refund({ reason: 'Trying again.' });
    expect(second.decisions[0]?.refund).toMatchObject({ id: 'refund-2', status: 'succeeded' });
    // A new decision, so a new key: the provider is not handed the failed attempt's.
    expect(h.billing.refund).toHaveBeenLastCalledWith(
      expect.objectContaining({ idempotencyKey: 'reservation-fee-refund:refund-2' }),
    );
    expect(h.refunds.map((row) => row.status)).toEqual(['failed', 'succeeded']);
  });

  it('asks again on the next read, with the same key, when the answer never came', async () => {
    const h = build({ refund: 'throw' });
    await h.decide({ decision: 'charge', reason: 'No show.' });
    // The press itself, then the read `refund` ends with: both threw, and the refund waits.
    const view = await h.refund();
    expect(view.decisions[0]?.refund).toMatchObject({ status: 'pending' });
    // In flight, it stands: a second press is refused rather than starting another.
    expect(await refusal(h.refund())).toMatchObject({ refusal: 'already_refunded' });

    h.answers.refund = { status: 'refunded', refundTransactionId: null };
    const later = await h.service.view(BUSINESS, RESERVATION, NOW);
    expect(later.decisions[0]?.refund).toMatchObject({ status: 'succeeded' });
    const keys = h.billing.refund.mock.calls.map(([request]) => request['idempotencyKey']);
    expect(new Set(keys)).toEqual(new Set(['reservation-fee-refund:refund-1']));
    expect(h.refunds).toHaveLength(1);
  });

  it('does not send the venue a share of a charge that was refunded first', async () => {
    const h = build({ paid: false });
    await h.decide({ decision: 'charge', reason: 'No show.' });
    const before = h.billing.payOut.mock.calls.length;
    const view = await h.refund();
    // Every read retries a share that could not be sent, except for a refunded charge.
    await h.service.view(BUSINESS, RESERVATION, NOW);
    expect(h.billing.payOut).toHaveBeenCalledTimes(before);
    expect(view.decisions[0]).toMatchObject({ paidOut: false, refund: { status: 'succeeded' } });
  });
});
