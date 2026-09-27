/**
 * The ticket module's seams: the payment listener that turns a ledger
 * envelope into an order decision, the two delayed-job schedulers, and the
 * `AUTH-6` contributor that detaches rather than deletes a financial record.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { TicketDataRightsContributor } from '../../../src/modules/rsvp/tickets/ticket-data-rights.contributor.js';
import { TicketPaymentListener } from '../../../src/modules/rsvp/tickets/ticket-payment.listener.js';
import {
  TICKET_PAYOUT_JOB,
  TICKET_SETTLE_JOB,
  TicketTimers,
} from '../../../src/modules/rsvp/tickets/ticket-timers.service.js';

const NOW = new Date('2026-09-20T12:00:00.000Z');

function envelope(
  subject: { type: string; id: string },
  payload: Record<string, unknown> | null,
): DomainEventEnvelope {
  return {
    id: 'env-1',
    name: 'ticket.payment.updated',
    subject,
    payload,
  } as DomainEventEnvelope;
}

function listener(order: { id: string; status: string } | null = { id: 'o', status: 'pending' }) {
  const store = { findOrderByTransaction: vi.fn(async () => order) };
  const orders = {
    disputeOpened: vi.fn(async () => undefined),
    disputeClosed: vi.fn(async () => undefined),
    settle: vi.fn(async () => undefined),
  };
  return { subject: new TicketPaymentListener(store as never, orders as never), store, orders };
}

describe('TicketPaymentListener', () => {
  it('ignores an envelope that names no transaction', async () => {
    const h = listener();
    await h.subject.onPayment(envelope({ type: 'order', id: 'o' }, null));
    await h.subject.onPayment(envelope({ type: 'order', id: 'o' }, { transactionId: 7 }));
    expect(h.store.findOrderByTransaction).not.toHaveBeenCalled();
  });

  it('reads the transaction from the subject or the payload', async () => {
    const h = listener();
    await h.subject.onPayment(envelope({ type: 'transaction', id: 'tx-1' }, {}));
    await h.subject.onPayment(envelope({ type: 'order', id: 'o' }, { transactionId: 'tx-2' }));
    expect(h.store.findOrderByTransaction.mock.calls).toEqual([['tx-1'], ['tx-2']]);
    expect(h.orders.settle).toHaveBeenCalledTimes(2);
  });

  it('does nothing for a transaction no order cites', async () => {
    const h = listener(null);
    await h.subject.onPayment(envelope({ type: 'transaction', id: 'tx' }, { status: 'succeeded' }));
    expect(h.orders.settle).not.toHaveBeenCalled();
  });

  it('routes disputes, reversals and a won dispute', async () => {
    const opened = listener();
    await opened.subject.onPayment(
      envelope({ type: 'transaction', id: 't' }, { status: 'disputed' }),
    );
    expect(opened.orders.disputeOpened).toHaveBeenCalledWith('o');

    const lost = listener();
    await lost.subject.onPayment(
      envelope({ type: 'transaction', id: 't' }, { status: 'reversed' }),
    );
    expect(lost.orders.disputeClosed).toHaveBeenCalledWith('o', false);

    const won = listener({ id: 'o', status: 'disputed' });
    await won.subject.onPayment(
      envelope({ type: 'transaction', id: 't' }, { status: 'succeeded' }),
    );
    expect(won.orders.disputeClosed).toHaveBeenCalledWith('o', true);
    expect(won.orders.settle).not.toHaveBeenCalled();

    const paid = listener({ id: 'o', status: 'pending' });
    await paid.subject.onPayment(
      envelope({ type: 'transaction', id: 't' }, { status: 'succeeded' }),
    );
    expect(paid.orders.settle).toHaveBeenCalledWith('o');
  });
});

describe('TicketTimers', () => {
  it('schedules both jobs keyed on the instant, never with a negative delay', async () => {
    const queues = { add: vi.fn(async (..._args: unknown[]) => undefined) };
    const timers = new TicketTimers(queues as never);
    const due = new Date(NOW.getTime() + 60_000);
    expect(await timers.scheduleSettle('o', due, NOW)).toBe(true);
    expect(await timers.schedulePayout('e', new Date(NOW.getTime() - 1), NOW)).toBe(true);
    expect(queues.add.mock.calls[0]).toEqual([
      expect.any(String),
      TICKET_SETTLE_JOB,
      { orderId: 'o', dueAt: due.getTime() },
      { idempotencyKey: `ticket-settle:o:${due.getTime()}`, delay: 60_000 },
    ]);
    expect(queues.add.mock.calls[1]?.[1]).toBe(TICKET_PAYOUT_JOB);
    expect(queues.add.mock.calls[1]?.[3]).toMatchObject({ delay: 0 });
    // `now` defaults to the moment of the call.
    expect(await timers.scheduleSettle('o', due)).toBe(true);
    expect(await timers.schedulePayout('e', due)).toBe(true);
  });

  it('answers false rather than throwing when the queue refuses', async () => {
    const queues = {
      add: vi
        .fn()
        .mockRejectedValueOnce(new Error('redis down'))
        .mockRejectedValueOnce('odd')
        .mockRejectedValueOnce(new Error('redis down'))
        .mockRejectedValueOnce('odd'),
    };
    const timers = new TicketTimers(queues as never);
    expect(await timers.scheduleSettle('o', NOW, NOW)).toBe(false);
    expect(await timers.scheduleSettle('o', NOW, NOW)).toBe(false);
    expect(await timers.schedulePayout('e', NOW, NOW)).toBe(false);
    expect(await timers.schedulePayout('e', NOW, NOW)).toBe(false);
  });
});

describe('TicketDataRightsContributor', () => {
  it('registers, detaches on erasure and exports the orders as numbers', async () => {
    let registered:
      | {
          erase: (userId: string) => Promise<unknown>;
          exportFor: (userId: string) => Promise<unknown>;
        }
      | undefined;
    const registry = {
      register: vi.fn((entry: typeof registered) => {
        registered = entry;
      }),
    };
    const store = {
      detach: vi.fn(async () => ({ orders: 2, payouts: 1 })),
      ordersForBuyer: vi.fn(async () => [
        {
          eventId: 'e',
          status: 'paid',
          currency: 'GBP',
          quantity: 2,
          subtotalMinor: '5000',
          discountMinor: '0',
          serviceFeeMinor: '250',
          totalMinor: '5250',
          refundedMinor: '0',
          promoCode: null,
          paidAt: NOW,
          createdAt: NOW,
        },
        {
          eventId: 'e',
          status: 'pending',
          currency: 'GBP',
          quantity: 1,
          subtotalMinor: '2500',
          discountMinor: '0',
          serviceFeeMinor: '0',
          totalMinor: '2500',
          refundedMinor: '0',
          promoCode: 'SPRING',
          paidAt: null,
          createdAt: NOW,
        },
      ]),
    };
    new TicketDataRightsContributor(registry as never, store as never).onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ticket_orders' }),
    );
    expect(await registered?.erase('u')).toEqual({
      removed: {},
      retained: { event_ticket_orders: 2, event_ticket_payouts: 1 },
    });
    const exported = (await registered?.exportFor('u')) as {
      ticketOrders: { totalMinor: number; paidAt: string | null }[];
    };
    expect(exported.ticketOrders.map((o) => [o.totalMinor, o.paidAt])).toEqual([
      [5250, NOW.toISOString()],
      [2500, null],
    ]);
    expect(store.ordersForBuyer).toHaveBeenCalledWith('u', 1_000);
  });
});
