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
  ReservationFeeChargeRow,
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
  let sequence = 0;

  const reservations = {
    findReservation: async (id: string) => (id === RESERVATION ? reservation : null),
    lockReservation: async (id: string) => (id === RESERVATION ? reservation : null),
    transaction: async <T>(work: (manager: object) => Promise<T>): Promise<T> => {
      const before = rows.length;
      try {
        const result = await work({});
        order.push('commit');
        return result;
      } catch (error) {
        rows.length = before;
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
  return { service, rows, order, billing, audit, decide };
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
    expect(h.billing.payOut).toHaveBeenCalledWith(
      expect.objectContaining({ chargeId: 'fee-1', amount: 2_500, feeAmount: 250 }),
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
