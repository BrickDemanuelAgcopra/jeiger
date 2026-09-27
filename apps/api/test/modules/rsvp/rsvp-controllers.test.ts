/**
 * The ticket, waitlist, check-in and attendance controllers: thin on purpose,
 * so what is worth asserting is that each parses its body against the
 * contract (a 400 before any service is asked), builds the actor from the
 * principal and the request, and forwards the path's ids.
 */

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  EventTicketCatalogueController,
  EventTicketsController,
  MeTicketsController,
} from '../../../src/modules/rsvp/tickets.controller.js';
import {
  EventAttendanceController,
  EventCheckInsController,
  EventWaitlistController,
  MeAttendanceController,
} from '../../../src/modules/rsvp/waitlist.controller.js';

import { stub } from './support/stub.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000a101';
const USER = 'aaaaaaaa-0000-4000-8000-00000000a101';
const TIER = 'cccccccc-0000-4000-8000-00000000a101';
const NOW = new Date('2026-09-20T12:00:00.000Z');

const principal = { id: USER, userType: 'consumer' } as never;
const request = { user: principal, geo: { country: 'GB' } } as never;
const actor = expect.objectContaining({ userId: USER });

const TIER_BODY = { name: 'Standard', priceMinor: 2_500 } as never;
const PROMO_BODY = { code: 'SPRING', kind: 'pct', value: 1_000 } as never;
const ORDER_BODY = { lines: [{ tierId: TIER, quantity: 2 }] } as never;

describe('EventTicketsController', () => {
  it('reads tiers as whoever is asking, signed in or not', async () => {
    const catalogue = stub({ publicTiers: [] });
    const controller = new EventTicketsController(
      catalogue as never,
      stub() as never,
      stub() as never,
      stub() as never,
      stub() as never,
    );
    await controller.tiers({ user: principal } as never, { eventId: EVENT });
    await controller.tiers({} as never, { eventId: EVENT });
    expect(catalogue['publicTiers']?.mock.calls).toEqual([
      [USER, EVENT],
      [null, EVENT],
    ]);
  });

  it('quotes and orders a parsed body, and refuses a malformed one', async () => {
    const checkout = stub();
    const controller = new EventTicketsController(
      stub() as never,
      checkout as never,
      stub() as never,
      stub() as never,
      stub() as never,
    );
    await controller.quote(principal, request, { eventId: EVENT }, ORDER_BODY);
    await controller.order(principal, request, { eventId: EVENT }, ORDER_BODY);
    expect(checkout['quote']).toHaveBeenCalledWith(
      actor,
      EVENT,
      expect.objectContaining({
        lines: [{ tierId: TIER, quantity: 2 }],
      }),
    );
    expect(checkout['checkout']).toHaveBeenCalledWith(actor, EVENT, expect.anything());
    await expect(
      controller.quote(principal, request, { eventId: EVENT }, { lines: [] } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reads sales and refunds as the organizer, defaulting the reason', async () => {
    const order = {
      id: 'order-1',
      eventId: EVENT,
      status: 'refunded',
      currency: 'GBP',
      quantity: 1,
      subtotalMinor: '2500',
      discountMinor: '0',
      serviceFeeMinor: '0',
      totalMinor: '2500',
      refundedMinor: '2500',
      promoCode: null,
      feeExempt: false,
      holdExpiresAt: null,
      paidAt: NOW,
      createdAt: NOW,
    };
    const orders = stub({ refund: order });
    const views = stub();
    const store = stub({ linesOf: [] });
    const controller = new EventTicketsController(
      stub() as never,
      stub() as never,
      orders as never,
      views as never,
      store as never,
    );
    await controller.sales(principal, request, { eventId: EVENT });
    expect(views['salesFor']).toHaveBeenCalledWith(actor, EVENT);

    const view = await controller.refund(
      principal,
      request,
      { eventId: EVENT, orderId: 'order-1' },
      {},
    );
    expect(view).toMatchObject({ id: 'order-1', refundedMinor: 2_500, eventTitle: null });
    expect(orders['refund']).toHaveBeenCalledWith(
      EVENT,
      'order-1',
      { type: 'organizer', id: USER },
      'organizer_refund',
    );
    await controller.refund(
      principal,
      request,
      { eventId: EVENT, orderId: 'order-1' },
      {
        reason: 'duplicate',
      },
    );
    expect(orders['refund']?.mock.calls[1]?.[3]).toBe('duplicate');
  });
});

describe('EventTicketCatalogueController', () => {
  it('forwards every tier and promo route', async () => {
    const catalogue = stub();
    const controller = new EventTicketCatalogueController(catalogue as never);
    const params = { eventId: EVENT };
    await controller.tiers(principal, request, params);
    await controller.createTier(principal, request, params, TIER_BODY);
    await controller.updateTier(principal, request, { eventId: EVENT, tierId: TIER }, TIER_BODY);
    await controller.deleteTier(principal, request, { eventId: EVENT, tierId: TIER });
    await controller.promos(principal, request, params);
    await controller.createPromo(principal, request, params, PROMO_BODY);
    await controller.updatePromo(principal, request, { eventId: EVENT, promoId: 'p' }, PROMO_BODY);
    await controller.deletePromo(principal, request, { eventId: EVENT, promoId: 'p' });

    expect(catalogue['updateTier']).toHaveBeenCalledWith(actor, EVENT, TIER, expect.anything());
    expect(catalogue['deletePromo']).toHaveBeenCalledWith(actor, EVENT, 'p');
    expect(catalogue['createPromo']).toHaveBeenCalledWith(
      actor,
      EVENT,
      expect.objectContaining({ code: 'SPRING', maxPerUser: 1, tierIds: [], active: true }),
    );
    await expect(
      controller.createTier(principal, request, params, { name: '' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MeTicketsController', () => {
  it('reads the wallet and one order', async () => {
    const views = stub();
    const controller = new MeTicketsController(views as never);
    await controller.mine(principal);
    await controller.one(principal, { orderId: 'order-1' });
    expect(views['mine']).toHaveBeenCalledWith(USER);
    expect(views['myOrder']).toHaveBeenCalledWith(USER, 'order-1');
  });
});

describe('the queue, the door and attendance', () => {
  it('forwards every waitlist route and parses its bodies', async () => {
    const waitlist = stub();
    const controller = new EventWaitlistController(waitlist as never);
    const params = { eventId: EVENT };
    const entry = { eventId: EVENT, entryId: 'w1' };
    await controller.line(principal, request, params);
    await controller.mine(principal, request, params);
    await controller.join(principal, request, params, {} as never);
    await controller.leave(principal, request, params);
    await controller.offer(principal, request, entry);
    await controller.reorder(principal, request, entry, { position: 2 } as never);
    await controller.removeEntry(principal, request, entry);
    expect(waitlist['join']).toHaveBeenCalledWith(actor, EVENT, { guests: 0 });
    expect(waitlist['reorder']).toHaveBeenCalledWith(actor, EVENT, 'w1', 2);
    await expect(
      controller.reorder(principal, request, entry, { position: 0 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('scans a token, lists and marks attendance, and pages the history', async () => {
    const attendance = stub();
    await new EventCheckInsController(attendance as never).scan(
      principal,
      request,
      { eventId: EVENT },
      { token: 'tok' } as never,
    );
    expect(attendance['scan']).toHaveBeenCalledWith(actor, EVENT, 'tok');

    const list = new EventAttendanceController(attendance as never);
    await list.list(principal, request, { eventId: EVENT });
    await list.mark(principal, request, { eventId: EVENT }, {
      userIds: [USER],
      status: 'no_show',
    } as never);
    expect(attendance['mark']).toHaveBeenCalledWith(actor, EVENT, [USER], 'no_show');

    const me = new MeAttendanceController(attendance as never);
    await me.history(principal, {} as never);
    await me.history(principal, { limit: 5, offset: 10 } as never);
    expect(attendance['historyOf']?.mock.calls).toEqual([
      [USER, 25, 0],
      [USER, 5, 10],
    ]);
  });
});
