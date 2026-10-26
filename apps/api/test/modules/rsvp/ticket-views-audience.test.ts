/**
 * `TicketViewsService` (the wallet, one order, the admin list, the sales page's
 * payout fields) and `EventBroadcastAudience` (P88a's event source): the read
 * paths `tickets.test.ts` and the broadcast suites do not reach.
 */

import { describe, expect, it, vi } from 'vitest';
import { LISTED_RSVP_STATUSES } from '@jeiger/contracts';

import { EventBroadcastAudience } from '../../../src/modules/rsvp/contributors/event-broadcast-audience.js';
import {
  ADMIN_TICKET_PAGE,
  TicketViewsService,
} from '../../../src/modules/rsvp/tickets/ticket-views.service.js';
import type { EventRsvpFacts } from '../../../src/modules/event/rsvps/event-rsvps.port.js';
import type { RsvpActor } from '../../../src/modules/rsvp/rsvp.types.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000d401';
const OTHER = 'eeeeeeee-0000-4000-8000-00000000d402';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000d401';
const BUYER = 'aaaaaaaa-0000-4000-8000-00000000d402';
const NOW = new Date('2026-09-20T12:00:00.000Z');

function facts(overrides: Partial<EventRsvpFacts> = {}): EventRsvpFacts {
  return {
    eventId: EVENT,
    type: 'standard',
    status: 'published',
    groupId: null,
    organizerUserId: ORGANIZER,
    title: 'A paid evening',
    startsAt: NOW,
    durationMin: 120,
    timezone: 'Europe/London',
    cancelReason: null,
    isPaid: true,
    currency: 'GBP',
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    eventId: EVENT,
    buyerUserId: BUYER,
    status: 'paid',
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
    feeExempt: false,
    transactionId: 'tx-1',
    holdExpiresAt: null,
    paidAt: NOW,
    createdAt: NOW,
    ...overrides,
  };
}

const ACTOR: RsvpActor = { userId: ORGANIZER, entitlement: { userId: ORGANIZER }, flags: {} };

function views(
  options: {
    orders?: Record<string, unknown>[];
    found?: (Record<string, unknown> | null)[];
    payout?: Record<string, unknown> | null;
    role?: string;
    facts?: EventRsvpFacts | undefined;
    namesFail?: boolean;
    factsThrow?: boolean;
  } = {},
) {
  const store = {
    ordersForBuyer: vi.fn(async () => options.orders ?? []),
    ordersFor: vi.fn(async () => options.orders ?? []),
    linesOfMany: vi.fn(async () => [
      {
        orderId: 'order-1',
        tierId: 't',
        tierName: 'GA',
        quantity: 2,
        unitPriceMinor: '2500',
        earlyBird: false,
        lineMinor: '5000',
      },
    ]),
    linesOf: vi.fn(async () => []),
    findOrder: vi.fn(),
    findPayout: vi.fn(async () => (options.payout === undefined ? null : options.payout)),
    adminList: vi.fn(async () => ({ items: options.orders ?? [], total: 7 })),
  };
  for (const found of options.found ?? []) store.findOrder.mockResolvedValueOnce(found);
  const orders = { settle: vi.fn(async () => true) };
  const payouts = { blockedReason: vi.fn(async () => null) };
  const events = {
    factsFor: vi.fn(async (eventId: string) => {
      if (options.factsThrow === true && eventId === OTHER) throw new Error('down');
      return 'facts' in options ? options.facts : facts({ eventId });
    }),
    roleOf: vi.fn(async () => options.role ?? 'editor'),
  };
  const names = {
    displayNamesOf: vi.fn(async () => {
      if (options.namesFail === true) throw new Error('profile down');
      return new Map([[BUYER, 'Bea']]);
    }),
  };
  const service = new TicketViewsService(
    store as never,
    orders as never,
    payouts as never,
    events as never,
    names as never,
  );
  return { service, store, orders, events, names };
}

describe('TicketViewsService', () => {
  it('the wallet gives each order its lines and its event, reading each event once', async () => {
    const h = views({
      orders: [orderRow(), orderRow({ id: 'order-2', eventId: OTHER })],
      factsThrow: true,
    });
    const wallet = await h.service.mine(BUYER);
    expect(wallet[0]).toMatchObject({ eventTitle: 'A paid evening', lines: [{ tierName: 'GA' }] });
    // A failing event read is a missing label, not a failed wallet.
    expect(wallet[1]).toMatchObject({ eventTitle: null, eventStartsAt: null, lines: [] });
    expect(h.events.factsFor).toHaveBeenCalledTimes(2);
  });

  it('one order: refuses somebody else’s, settles a pending one on the way', async () => {
    await expect(views({ found: [null] }).service.myOrder(BUYER, 'order-1')).rejects.toMatchObject({
      reason: 'order_not_found',
    });
    await expect(
      views({ found: [orderRow({ buyerUserId: 'x' })] }).service.myOrder(BUYER, 'order-1'),
    ).rejects.toMatchObject({ reason: 'order_not_found' });

    const pending = views({
      found: [orderRow({ status: 'pending' }), orderRow({ status: 'paid' })],
    });
    const view = await pending.service.myOrder(BUYER, 'order-1', NOW);
    expect(pending.orders.settle).toHaveBeenCalledWith('order-1', NOW);
    expect(view.status).toBe('paid');

    const vanished = views({ found: [orderRow(), null], facts: undefined });
    const fallback = await vanished.service.myOrder(BUYER, 'order-1');
    expect(fallback).toMatchObject({ id: 'order-1', eventTitle: null });
    expect(vanished.orders.settle).not.toHaveBeenCalled();
  });

  it('the sales page reports a recorded payout, and names nobody when names fail', async () => {
    const h = views({
      orders: [orderRow(), orderRow({ id: 'o2', buyerUserId: null, status: 'pending' })],
      payout: {
        status: 'paid',
        transactionId: 'tx-p',
        amountMinor: '5000',
        payoutDueAt: NOW,
        paidOutAt: NOW,
      },
      namesFail: true,
    });
    const summary = await h.service.salesFor(ACTOR, EVENT);
    expect(summary).toMatchObject({
      payoutStatus: 'paid',
      payoutMinor: 5_000,
      payoutDueAt: NOW.toISOString(),
      paidOutAt: NOW.toISOString(),
      pendingOrders: 1,
    });
    expect(summary.rows.map((r) => r.buyerName)).toEqual([null, null]);

    const unpaid = views({
      payout: {
        status: 'none',
        transactionId: null,
        amountMinor: null,
        payoutDueAt: NOW,
        paidOutAt: null,
      },
    });
    expect(await unpaid.service.salesFor(ACTOR, EVENT)).toMatchObject({
      payoutMinor: null,
      paidOutAt: null,
    });
  });

  it('the sales page is for editors of an event that exists', async () => {
    await expect(views({ role: 'viewer' }).service.salesFor(ACTOR, EVENT)).rejects.toThrow();
    await expect(views({ facts: undefined }).service.salesFor(ACTOR, EVENT)).rejects.toThrow();
  });

  it('the admin list pages by fifty and passes only the filters given', async () => {
    const h = views({ orders: [orderRow()] });
    const page = await h.service.forAdmin({ page: 0 });
    expect(page).toMatchObject({
      total: 7,
      items: [{ id: 'order-1', eventTitle: 'A paid evening' }],
    });
    expect(h.store.adminList).toHaveBeenCalledWith({ limit: ADMIN_TICKET_PAGE, offset: 0 });
    await h.service.forAdmin({
      eventId: EVENT,
      buyerUserId: BUYER,
      statuses: ['paid'],
      page: 3,
    });
    expect(h.store.adminList).toHaveBeenLastCalledWith({
      eventId: EVENT,
      buyerUserId: BUYER,
      statuses: ['paid'],
      limit: ADMIN_TICKET_PAGE,
      offset: 2 * ADMIN_TICKET_PAGE,
    });
  });
});

describe('EventBroadcastAudience', () => {
  function audience(options: { facts?: EventRsvpFacts | undefined; role?: string | null } = {}) {
    const registry = { register: vi.fn() };
    const store = {
      activeWaitlistCount: vi.fn(async () => 4),
      rsvpCountWith: vi.fn(async () => 9),
      activeWaitlistPage: vi.fn(async () => ['w1', 'w2']),
      rsvpPageWith: vi.fn(async () => ['u1']),
      broadcastFactsAmong: vi.fn(async () => [
        {
          userId: 'u1',
          status: 'going',
          guests: 1,
          respondedAt: NOW,
          attendance: null,
        },
      ]),
    };
    const events = {
      factsFor: vi.fn(async () => ('facts' in options ? options.facts : facts())),
      roleOf: vi.fn(async () => (options.role === undefined ? 'editor' : options.role)),
    };
    const source = new EventBroadcastAudience(
      registry as never,
      store as never,
      events as never,
      { applies: async () => false } as never,
    );
    return { source, registry, store };
  }

  it('registers itself', () => {
    const h = audience();
    h.source.onModuleInit();
    expect(h.registry.register).toHaveBeenCalledWith(h.source);
  });

  it('describes a published event, untitled or official, and not a draft or a missing one', async () => {
    expect(await audience().source.describe(EVENT)).toEqual({ name: 'A paid evening' });
    expect(await audience({ facts: facts({ title: null }) }).source.describe(EVENT)).toEqual({
      name: 'An event',
    });
    expect(await audience({ facts: facts({ type: 'community' }) }).source.describe(EVENT)).toEqual({
      name: 'A paid evening',
      sentAs: 'platform',
    });
    expect(await audience({ facts: facts({ status: 'draft' }) }).source.describe(EVENT)).toBeNull();
    expect(await audience({ facts: undefined }).source.describe(EVENT)).toBeNull();
  });

  it('lets editors and hosts broadcast, nobody else', async () => {
    expect(await audience({ role: 'editor' }).source.mayBroadcast('u', EVENT)).toBe(true);
    expect(await audience({ role: 'host' }).source.mayBroadcast('u', EVENT)).toBe(true);
    expect(await audience({ role: 'viewer' }).source.mayBroadcast('u', EVENT)).toBe(false);
    expect(await audience({ role: null }).source.mayBroadcast('u', EVENT)).toBe(false);
  });

  it('counts and pages the queue apart from the RSVP statuses', async () => {
    const h = audience();
    expect(await h.source.count(EVENT, 'waitlist')).toBe(4);
    expect(await h.source.count(EVENT, 'attendees')).toBe(9);
    expect(h.store.rsvpCountWith).toHaveBeenCalledWith(EVENT, LISTED_RSVP_STATUSES);
    await h.source.count(EVENT, 'going');
    expect(h.store.rsvpCountWith).toHaveBeenLastCalledWith(EVENT, ['going']);

    expect(await h.source.page(EVENT, 'waitlist', null, 2)).toEqual({
      userIds: ['w1', 'w2'],
      nextCursor: 'w2',
    });
    expect(await h.source.page(EVENT, 'maybe', 'a', 5)).toEqual({
      userIds: ['u1'],
      nextCursor: null,
    });
    await expect(h.source.count(EVENT, 'members')).rejects.toThrow('no "members" audience');
  });

  it('answers membership and export cells from the facts', async () => {
    const h = audience();
    expect([...(await h.source.among(EVENT, ['u1', 'u2']))]).toEqual(['u1']);
    expect(await h.source.exportCells(EVENT, ['u1'])).toEqual(
      new Map([['u1', ['going', 1, NOW.toISOString(), null]]]),
    );
  });
});
