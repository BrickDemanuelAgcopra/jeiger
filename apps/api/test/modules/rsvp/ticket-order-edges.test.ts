/**
 * `TicketOrderService` — the branches `tickets.test.ts` leaves: disputes, the
 * refusals in front of a settle, the RSVP a settled order writes or rewrites,
 * a removed attendee, promo recounts, the payout it opens and the job it
 * schedules, and the refund's arithmetic on a partial refund.
 */

import { describe, expect, it, vi } from 'vitest';

import { TicketOrderService } from '../../../src/modules/rsvp/tickets/ticket-order.service.js';
import type { EventRsvpFacts } from '../../../src/modules/event/rsvps/event-rsvps.port.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000f001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000f001';
const BUYER = 'aaaaaaaa-0000-4000-8000-00000000f002';
const NOW = new Date('2026-09-20T12:00:00.000Z');
const STARTS = new Date('2026-10-01T18:00:00.000Z');

function facts(overrides: Partial<EventRsvpFacts> = {}): EventRsvpFacts {
  return {
    eventId: EVENT,
    type: 'standard',
    status: 'published',
    groupId: null,
    organizerUserId: ORGANIZER,
    title: 'A paid evening',
    startsAt: STARTS,
    durationMin: 120,
    timezone: 'Europe/London',
    cancelReason: null,
    isPaid: true,
    currency: 'GBP',
    ...overrides,
  };
}

interface Options {
  order?: Record<string, unknown> | null;
  locked?: Record<string, unknown> | null;
  charge?: { status: string } | null | 'throws';
  tickets?: number;
  existing?: Record<string, unknown>;
  facts?: EventRsvpFacts | undefined;
  payout?: Record<string, unknown> | null;
  role?: string;
  lapsed?: Record<string, unknown>[];
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    eventId: EVENT,
    buyerUserId: BUYER,
    status: 'pending',
    currency: 'GBP',
    region: null,
    quantity: 2,
    subtotalMinor: '5000',
    discountMinor: '0',
    serviceFeeMinor: '500',
    totalMinor: '5500',
    refundedMinor: '0',
    promoCodeId: null,
    promoCode: null,
    transactionId: 'tx-1',
    holdExpiresAt: new Date(NOW.getTime() + 60_000),
    paidAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

function harness(options: Options = {}) {
  const order = options.order === undefined ? orderRow() : options.order;
  const locked = options.locked === undefined ? order : options.locked;
  const transitions: unknown[][] = [];
  const store = {
    transaction: vi.fn(async (work: (m: unknown) => Promise<unknown>) => work({})),
    findOrder: vi.fn(async () => order),
    findOrderForUpdate: vi.fn(async () => locked),
    transitionOrder: vi.fn(async (...args: unknown[]) => {
      transitions.push(args);
    }),
    settledTicketsFor: vi.fn(async () => options.tickets ?? 0),
    recountPromo: vi.fn(async () => undefined),
    openPayout: vi.fn(async () => undefined),
    findPayout: vi.fn(async () => (options.payout === undefined ? null : options.payout)),
    lapsedHolds: vi.fn(async () => options.lapsed ?? []),
    paidOrdersFor: vi.fn(async () => (order === null ? [] : [order])),
  };
  const rsvps = {
    lockEvent: vi.fn(async () => undefined),
    find: vi.fn(async () => options.existing),
    insert: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
  const ledger = {
    findById: vi.fn(async () => {
      if (options.charge === 'throws') throw new Error('ledger down');
      return options.charge === undefined ? { status: 'pending' } : options.charge;
    }),
    recordReversal: vi.fn(async () => ({ id: 'tx-refund' })),
  };
  const events = {
    factsFor: vi.fn(async () => ('facts' in options ? options.facts : facts())),
    roleOf: vi.fn(async () => options.role ?? 'editor'),
  };
  const config = {
    get: vi.fn(async (key: string) => (key === 'ticket.payout_delay_hours' ? 24 : true)),
  };
  const notifier = {
    ticketPurchased: vi.fn(async () => undefined),
    ticketRefunded: vi.fn(async () => undefined),
  };
  const rsvpEvents = { ticketOrderUpdated: vi.fn(async () => undefined) };
  const timers = { schedulePayout: vi.fn(async () => true) };
  const billing = {
    refund: vi.fn(async (request: { amount: number }) => ({
      refundTransactionId: 'tx-refund',
      amount: request.amount,
    })),
  };
  const service = new TicketOrderService(
    store as never,
    rsvps as never,
    timers as never,
    events as never,
    ledger as never,
    config as never,
    notifier as never,
    rsvpEvents as never,
    billing as never,
  );
  return {
    service,
    store,
    rsvps,
    ledger,
    billing,
    events,
    config,
    notifier,
    rsvpEvents,
    timers,
    transitions,
  };
}

describe('settle refuses before it asks anything', () => {
  it('a missing, settled or unlinked order, or an unreadable charge', async () => {
    expect(await harness({ order: null }).service.settle('order-1', NOW)).toBe(false);
    expect(await harness({ order: orderRow({ status: 'paid' }) }).service.settle('o', NOW)).toBe(
      false,
    );
    const unlinked = harness({ order: orderRow({ transactionId: null }) });
    expect(await unlinked.service.settle('o', NOW)).toBe(false);
    expect(unlinked.ledger.findById).not.toHaveBeenCalled();
    expect(await harness({ charge: null }).service.settle('o', NOW)).toBe(false);
    expect(await harness({ charge: 'throws' }).service.settle('o', NOW)).toBe(false);
  });

  it('closes a cancelled charge with its own reason', async () => {
    const h = harness({ charge: { status: 'cancelled' } });
    expect(await h.service.settle('o', NOW)).toBe(true);
    expect(h.transitions[0]?.[5]).toBe('payment_cancelled');
  });

  it('abandon and a close that finds nothing to move', async () => {
    const h = harness();
    expect(await h.service.abandon('o', 'hold_lapsed', NOW)).toBe(true);
    expect(await harness({ locked: null }).service.abandon('o', 'x', NOW)).toBe(false);
    expect(
      await harness({ locked: orderRow({ status: 'paid' }) }).service.abandon('o', 'x', NOW),
    ).toBe(false);
  });
});

describe('markPaid', () => {
  it('finds nothing to do for a vanished or already-paid order', async () => {
    expect(await harness({ order: null }).service.markPaid('o', NOW)).toBe(false);
    expect(
      await harness({ locked: orderRow({ status: 'refunded' }) }).service.markPaid('o', NOW),
    ).toBe(false);
  });

  it('writes a new Yes for a first-time buyer and recounts the promo', async () => {
    const h = harness({
      order: orderRow({ promoCodeId: 'promo-1' }),
      tickets: 3,
      payout: { status: 'none', payoutDueAt: new Date('2026-10-02T20:00:00.000Z') },
    });
    expect(await h.service.markPaid('o', NOW)).toBe(true);
    expect(h.rsvps.insert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: BUYER, status: 'going', guests: 2 }),
      {},
    );
    expect(h.store.recountPromo).toHaveBeenCalledWith('promo-1', {});
    // The payout opens after the event ends, plus the delay.
    expect(h.store.openPayout).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        organizerUserId: ORGANIZER,
        payoutDueAt: new Date(STARTS.getTime() + 120 * 60_000 + 24 * 3_600_000),
      }),
    );
    expect(h.notifier.ticketPurchased).toHaveBeenCalled();
    expect(h.timers.schedulePayout).toHaveBeenCalledWith(
      EVENT,
      new Date('2026-10-02T20:00:00.000Z'),
      NOW,
    );
  });

  it('rewrites an existing answer, stamping a first Yes only once', async () => {
    const fresh = harness({
      tickets: 1,
      existing: { id: 'r1', status: 'maybe', firstGoingAt: null },
    });
    await fresh.service.markPaid('o', NOW);
    expect(fresh.rsvps.update).toHaveBeenCalledWith(
      'r1',
      { status: 'going', guests: 0, respondedAt: NOW, firstGoingAt: NOW },
      {},
    );

    const before = harness({
      tickets: 2,
      existing: { id: 'r1', status: 'not_going', firstGoingAt: STARTS },
    });
    await before.service.markPaid('o', NOW);
    expect(before.rsvps.update).toHaveBeenCalledWith(
      'r1',
      { status: 'going', guests: 1, respondedAt: NOW },
      {},
    );
  });

  it('honours the payment but leaves a removed attendee removed', async () => {
    const h = harness({ tickets: 2, existing: { id: 'r1', status: 'removed' } });
    expect(await h.service.markPaid('o', NOW)).toBe(true);
    expect(h.rsvps.update).not.toHaveBeenCalled();
    expect(h.rsvps.insert).not.toHaveBeenCalled();
  });

  it('writes no RSVP for a detached buyer and notifies nobody', async () => {
    const h = harness({ order: orderRow({ buyerUserId: null }) });
    expect(await h.service.markPaid('o', NOW)).toBe(true);
    expect(h.store.settledTicketsFor).not.toHaveBeenCalled();
    expect(h.rsvpEvents.ticketOrderUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null, change: 'paid' }),
    );
    expect(h.notifier.ticketPurchased).not.toHaveBeenCalled();
  });

  it('opens the payout from now when the event has no start or is gone, in the region', async () => {
    const h = harness({ facts: undefined, order: orderRow({ region: 'GB' }) });
    await h.service.markPaid('o', NOW);
    expect(h.store.openPayout).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        organizerUserId: null,
        payoutDueAt: new Date(NOW.getTime() + 24 * 3_600_000),
      }),
    );
    expect(h.config.get).toHaveBeenCalledWith('ticket.payout_delay_hours', { region: 'GB' });
    // No facts: the buyer is not told.
    expect(h.notifier.ticketPurchased).not.toHaveBeenCalled();

    const noDuration = harness({ facts: facts({ durationMin: null }) });
    await noDuration.service.markPaid('o', NOW);
    expect(noDuration.store.openPayout).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ payoutDueAt: new Date(STARTS.getTime() + 24 * 3_600_000) }),
    );
  });

  it('schedules no job for a payout already in flight', async () => {
    const h = harness({ payout: { status: 'pending', payoutDueAt: NOW } });
    await h.service.markPaid('o', NOW);
    expect(h.timers.schedulePayout).not.toHaveBeenCalled();
  });
});

describe('disputes', () => {
  it('opens a dispute on a paid order and withdraws the Yes when nothing stays settled', async () => {
    const h = harness({
      order: orderRow({ status: 'paid', promoCodeId: 'p' }),
      tickets: 0,
      existing: { id: 'r1', status: 'going' },
    });
    expect(await h.service.disputeOpened('o', NOW)).toBe(true);
    expect(h.transitions[0]?.[2]).toBe('disputed');
    expect(h.store.recountPromo).toHaveBeenCalled();
  });

  it('a won dispute returns the order to paid; a lost one charges it back', async () => {
    const won = harness({ order: orderRow({ status: 'disputed' }), tickets: 2 });
    expect(await won.service.disputeClosed('o', true, NOW)).toBe(true);
    expect(won.transitions[0]?.[2]).toBe('paid');

    const lost = harness({
      order: orderRow({ status: 'disputed' }),
      tickets: 0,
      existing: { id: 'r1', status: 'going' },
    });
    expect(await lost.service.disputeClosed('o', false, NOW)).toBe(true);
    expect(lost.transitions[0]?.[2]).toBe('charged_back');
    expect(lost.rsvps.update).toHaveBeenCalledWith(
      'r1',
      { status: 'not_going', guests: 0, respondedAt: NOW },
      {},
    );
  });

  it('leaves an absent or removed RSVP alone when the party drops to zero', async () => {
    const absent = harness({ order: orderRow({ status: 'disputed' }) });
    await absent.service.disputeClosed('o', false, NOW);
    expect(absent.rsvps.update).not.toHaveBeenCalled();
    const removed = harness({
      order: orderRow({ status: 'disputed' }),
      existing: { id: 'r1', status: 'removed' },
    });
    await removed.service.disputeClosed('o', false, NOW);
    expect(removed.rsvps.update).not.toHaveBeenCalled();
  });

  it('moves nothing for a vanished order or a transition the table refuses', async () => {
    expect(await harness({ order: null }).service.disputeOpened('o', NOW)).toBe(false);
    expect(await harness({ locked: null }).service.disputeOpened('o', NOW)).toBe(false);
    expect(
      await harness({ order: orderRow({ status: 'refunded' }) }).service.disputeClosed(
        'o',
        true,
        NOW,
      ),
    ).toBe(false);
  });

  it('defaults now on every entry point', async () => {
    expect(await harness({ order: null }).service.disputeOpened('o')).toBe(false);
    expect(await harness({ order: null }).service.disputeClosed('o', false)).toBe(false);
    expect(await harness({ locked: null }).service.abandon('o', 'x')).toBe(false);
    expect(await harness({ order: null }).service.settle('o')).toBe(false);
    expect(await harness({ order: null }).service.markPaid('o')).toBe(false);
  });
});

describe('refund', () => {
  it('refunds only what is left after an earlier partial refund, as an admin', async () => {
    const h = harness({
      order: orderRow({ status: 'paid', refundedMinor: '1500', promoCodeId: 'p', region: 'GB' }),
      tickets: 0,
    });
    await h.service.refund(EVENT, 'o', { type: 'admin', id: 'staff' }, 'goodwill', NOW);
    expect(h.billing.refund).toHaveBeenCalledWith({
      transactionId: 'tx-1',
      amount: 4_000,
      actorId: 'staff',
      surface: 'admin',
      orderId: 'order-1',
    });
    expect(h.transitions[0]?.[3]).toBe('admin');
    expect(h.transitions[0]?.[6]).toEqual({
      refundedMinor: '5500',
      refundTransactionId: 'tx-refund',
    });
    expect(h.notifier.ticketRefunded).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      4_000,
    );
    expect(h.config.get).toHaveBeenCalledWith('ticket.service_fee_refundable', { region: 'GB' });
    expect(h.events.roleOf).not.toHaveBeenCalled();
  });

  it('refuses a fully refunded order and an order on another event', async () => {
    await expect(
      harness({ order: orderRow({ status: 'paid', refundedMinor: '5500' }) }).service.refund(
        EVENT,
        'o',
        { type: 'admin', id: 'staff' },
        'x',
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'order_not_refundable' });
    await expect(
      harness({ order: orderRow({ eventId: 'other' }) }).service.refund(
        EVENT,
        'o',
        { type: 'admin', id: 'staff' },
        'x',
      ),
    ).rejects.toMatchObject({ reason: 'order_not_found' });
    await expect(
      harness({ order: null }).service.refund(EVENT, 'o', { type: 'admin', id: 's' }, 'x'),
    ).rejects.toMatchObject({ reason: 'order_not_found' });
    await expect(
      harness({ order: orderRow({ status: 'paid', transactionId: null }) }).service.refund(
        EVENT,
        'o',
        { type: 'admin', id: 's' },
        'x',
      ),
    ).rejects.toMatchObject({ reason: 'order_not_refundable' });
  });

  it('answers the order when it moved under the lock after Stripe refunded, and falls back to the read order', async () => {
    // The money has already gone back, so a refusal would be untrue: the order
    // is answered as it now stands, with nothing transitioned or announced.
    const h = harness({
      order: orderRow({ status: 'paid' }),
      locked: orderRow({ status: 'refunded' }),
    });
    await expect(
      h.service.refund(EVENT, 'o', { type: 'organizer', id: ORGANIZER }, 'x', NOW),
    ).resolves.toMatchObject({ id: 'order-1' });
    expect(h.billing.refund).toHaveBeenCalledTimes(1);
    expect(h.transitions).toHaveLength(0);
    expect(h.notifier.ticketRefunded).not.toHaveBeenCalled();

    const gone = harness({ order: orderRow({ status: 'paid' }) });
    gone.store.findOrder
      .mockResolvedValueOnce(orderRow({ status: 'paid' }))
      .mockResolvedValueOnce(orderRow({ status: 'paid' }))
      .mockResolvedValueOnce(null);
    const result = await gone.service.refund(EVENT, 'o', { type: 'organizer', id: ORGANIZER }, 'x');
    expect(result.id).toBe('order-1');
  });
});

describe('sweepHolds', () => {
  it('settles what paid, abandons what did not, and counts both', async () => {
    const h = harness({
      lapsed: [orderRow(), orderRow({ id: 'order-2' })],
      charge: { status: 'succeeded' },
    });
    expect(await h.service.sweepHolds(NOW, 10)).toBe(2);

    const stuck = harness({ lapsed: [orderRow()], locked: orderRow({ status: 'paid' }) });
    expect(await stuck.service.sweepHolds(NOW, 10)).toBe(0);
  });
});

describe('TASK-264: a Meetup refunds by itself', () => {
  it('refunds a guest who left, as the guest, through the event surface', async () => {
    const h = harness({ order: orderRow({ status: 'paid' }), tickets: 0 });
    expect(
      await h.service.refundBuyer(EVENT, BUYER, { type: 'user', id: BUYER }, 'left', NOW),
    ).toBe(1);
    expect(h.store.paidOrdersFor).toHaveBeenCalledWith(EVENT, BUYER);
    expect(h.billing.refund).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: BUYER, surface: 'event', amount: 5_500 }),
    );
    expect(h.transitions[0]?.[3]).toBe('user');
    expect(h.events.roleOf).not.toHaveBeenCalled();
  });

  it('refunds every paid order of a cancelled event as the system, and rethrows a failure', async () => {
    const h = harness({ order: orderRow({ status: 'paid' }), tickets: 0 });
    expect(await h.service.refundEvent(EVENT, ORGANIZER, NOW)).toBe(1);
    expect(h.store.paidOrdersFor).toHaveBeenCalledWith(EVENT);
    expect(h.transitions[0]?.[3]).toBe('system');

    const broken = harness({ order: orderRow({ status: 'paid' }) });
    broken.billing.refund.mockRejectedValueOnce(new Error('stripe down'));
    await expect(broken.service.refundEvent(EVENT, ORGANIZER, NOW)).rejects.toThrow(/stripe down/);
  });

  it('nothing paid is nothing refunded', async () => {
    const h = harness({ order: null });
    expect(await h.service.refundEvent(EVENT, ORGANIZER, NOW)).toBe(0);
    expect(h.billing.refund).not.toHaveBeenCalled();
  });
});
