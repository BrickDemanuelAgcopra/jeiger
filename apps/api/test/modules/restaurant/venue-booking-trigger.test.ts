/**
 * P44 acceptance · **booking created at the correct trigger per config**
 * (PDD §8.5: "`event.confirmed` (or `event.sent` if config
 * `venue.request_on_send=true`) → `venue_bookings` row").
 *
 * The matrix is the whole criterion: two triggers × the two values of the
 * config row, plus the redelivery every at-least-once consumer must survive and
 * the routing that makes the row visible to the venue at all.
 */

import { describe, expect, it } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { VenueBookingTriggerListener } from '../../../src/modules/restaurant/venue-booking-trigger.listener.js';
import { venueRequestDue } from '../../../src/modules/restaurant/venue-booking.service.js';
import {
  BAKERY,
  COCKTAIL,
  EVENT,
  LOAF,
  MANAGER,
  ORGANIZER,
  OTHER_VENUE,
  STARTS_AT,
  VENUE,
  facts,
  harness,
  statusesPublished,
  templatesFired,
} from './support/restaurant-fakes.js';

function envelope(name: DomainEventEnvelope['name'], eventId = EVENT): DomainEventEnvelope {
  return {
    id: '11111111-0000-4000-8000-000000000001',
    version: 1,
    occurredAt: new Date().toISOString(),
    name,
    actor: { type: 'user', id: ORGANIZER },
    subject: { type: 'event', id: eventId },
    payload: { eventId },
  };
}

describe('the trigger matrix (venue.request_on_send)', () => {
  it.each([
    // trigger,     requestOnSend, booked?
    ['sent', false, false],
    ['confirmed', false, true],
    ['sent', true, true],
    ['confirmed', true, true],
  ] as const)('event.%s with request_on_send=%s books: %s', async (trigger, onSend, booked) => {
    const { service, store } = harness({ requestOnSend: onSend });

    const result = await service.onTrigger(EVENT, trigger);

    expect(result !== null).toBe(booked);
    expect(store.active()).toHaveLength(booked ? 1 : 0);
  });

  it('asks the venue once when it was asked at send and the event is then confirmed', async () => {
    const { service, store, bus } = harness({ requestOnSend: true });

    const atSend = await service.onTrigger(EVENT, 'sent');
    const atConfirm = await service.onTrigger(EVENT, 'confirmed');

    expect(atConfirm?.id).toBe(atSend?.id);
    expect(store.rows.size).toBe(1);
    expect(statusesPublished(bus)).toEqual(['requested']);
  });

  it('survives a redelivered event.confirmed with one row and one thread', async () => {
    const { service, store, threads, notifications } = harness();

    await service.onTrigger(EVENT, 'confirmed');
    await service.onTrigger(EVENT, 'confirmed');

    expect(store.rows.size).toBe(1);
    expect(threads.opened.filter((t) => t.subjectType === 'venue_booking')).toHaveLength(1);
    expect(
      templatesFired(notifications).filter((k) => k === 'business.venue_request'),
    ).toHaveLength(1);
  });

  it('agrees with venueRequestDue on every state', () => {
    expect(venueRequestDue('Draft', true)).toBe(false);
    expect(venueRequestDue('Sent', false)).toBe(false);
    expect(venueRequestDue('Sent', true)).toBe(true);
    expect(venueRequestDue('PartiallyAccepted', true)).toBe(true);
    expect(venueRequestDue('Confirmed', false)).toBe(true);
    expect(venueRequestDue('Cancelled', true)).toBe(false);
    expect(venueRequestDue('Expired', true)).toBe(false);
  });
});

describe('what the request is made of', () => {
  it('takes the slot from the event’s start and duration, and the party from its facts', async () => {
    const { service } = harness();

    const booking = await service.onTrigger(EVENT, 'confirmed');

    expect(booking).toMatchObject({
      businessId: VENUE,
      slotStart: STARTS_AT,
      slotEnd: new Date(STARTS_AT.getTime() + 120 * 60_000),
      partySize: 10,
      status: 'requested',
      capacityBlocked: false,
    });
  });

  it('records the pre-order of themed products the venue sells, at catalogue price', async () => {
    const { service, facts: all } = harness();
    all.set(EVENT, facts({ themeProductIds: [COCKTAIL, LOAF] }));

    const booking = await service.onTrigger(EVENT, 'confirmed');

    // The loaf is another business's product: a theme notice, not a pre-order.
    expect(booking?.preorder).toEqual([
      { productId: COCKTAIL, name: 'Negroni', quantity: 1, unitPriceMinor: 1200, currency: 'GBP' },
    ]);
  });

  it('books nothing for an event without a venue, a slot or an organizer', async () => {
    for (const missing of [
      { venueBusinessId: null },
      { startsAt: null },
      { durationMin: null },
      { organizerUserId: null },
      { status: 'cancelled' as const },
    ]) {
      const { service, store, facts: all } = harness();
      all.set(EVENT, facts(missing));
      // oxlint-disable-next-line no-await-in-loop
      expect(await service.onTrigger(EVENT, 'confirmed')).toBeNull();
      expect(store.rows.size).toBe(0);
    }
  });

  it('books nothing at a venue that stopped being bookable, and says nothing to it', async () => {
    const { service, store, venues, threads } = harness();
    venues.set(VENUE, { ...venues.get(VENUE)!, bookable: false });

    expect(await service.onTrigger(EVENT, 'confirmed')).toBeNull();
    expect(store.rows.size).toBe(0);
    expect(threads.opened.filter((t) => t.subjectType === 'venue_booking')).toHaveLength(0);
  });

  it('answers null for an event that does not exist', async () => {
    const { service } = harness();
    expect(await service.onTrigger('eeeeeeee-0000-4000-8000-0000000000ff', 'confirmed')).toBeNull();
  });
});

describe('routing into the business inbox (INB-1)', () => {
  it('opens a Venue request thread about the booking, with the organizer as the customer', async () => {
    const { service, threads, store } = harness();

    const booking = await service.onTrigger(EVENT, 'confirmed');

    const thread = threads.opened.find((t) => t.subjectType === 'venue_booking');
    expect(thread).toMatchObject({
      businessId: VENUE,
      customerId: ORGANIZER,
      subjectId: booking?.id,
      title: 'Venue request · Cocktail night',
    });
    expect(thread?.body).toContain('party of 10');
    expect(thread?.body).toContain('Pre-order: 1 × Negroni');
    expect(store.rows.get(booking!.id)?.conversationId).toBe(thread?.conversationId);
  });

  it('tells the inbox team with business.venue_request and a dashboard link', async () => {
    const { service, notifications, threads } = harness();

    await service.onTrigger(EVENT, 'confirmed');
    const thread = threads.opened.find((t) => t.subjectType === 'venue_booking');

    const call = notifications.trigger.mock.calls.find(
      (args) => (args[0] as { templateKey: string }).templateKey === 'business.venue_request',
    )?.[0] as { recipients: { userId: string }[]; variables: Record<string, string> };
    expect(call.recipients).toEqual([{ userId: MANAGER }]);
    expect(call.variables).toMatchObject({
      businessName: 'The Old Hall',
      eventTitle: 'Cocktail night',
      partySize: '10',
      inboxUrl: `/b/${VENUE}/inbox/${thread?.conversationId}`,
    });
  });

  it('keeps the booking when the inbox is down, and routes it on the next delivery', async () => {
    const { service, threads, store } = harness();
    threads.failing = true;

    const booking = await service.onTrigger(EVENT, 'confirmed');
    expect(booking).not.toBeNull();
    expect(store.rows.get(booking!.id)?.conversationId).toBeNull();

    threads.failing = false;
    await service.onTrigger(EVENT, 'confirmed');
    expect(store.rows.get(booking!.id)?.conversationId).not.toBeNull();
  });

  it('emits venue.booking.updated with ids, status and slot, never a note', async () => {
    const { service, bus } = harness();

    const booking = await service.onTrigger(EVENT, 'confirmed');

    const published = bus.publish.mock.calls[0]?.[0] as {
      name: string;
      subject: { type: string; id: string };
      payload: Record<string, unknown>;
    };
    expect(published.name).toBe('venue.booking.updated');
    expect(published.subject).toEqual({ type: 'venue_booking', id: booking?.id });
    expect(Object.keys(published.payload).toSorted()).toEqual(
      ['bookingId', 'businessId', 'eventId', 'slotEnd', 'slotStart', 'status'].toSorted(),
    );
  });
});

describe('theme-product notices (feature map §11, §24)', () => {
  it('tells every other business whose products are the theme, once, at the same trigger', async () => {
    const { service, threads, store, facts: all, notifications } = harness();
    all.set(EVENT, facts({ themeProductIds: [COCKTAIL, LOAF] }));

    await service.onTrigger(EVENT, 'sent'); // not due with request_on_send=false
    expect(store.notices.size).toBe(0);

    await service.onTrigger(EVENT, 'confirmed');
    await service.onTrigger(EVENT, 'confirmed');

    expect([...store.notices.values()].map((n) => n.businessId)).toEqual([BAKERY]);
    const notice = threads.opened.filter((t) => t.subjectType === 'theme_notice');
    expect(notice).toHaveLength(1);
    expect(notice[0]?.body).toContain('Sourdough loaf');
    expect(
      templatesFired(notifications).filter((k) => k === 'business.theme_product_used'),
    ).toHaveLength(1);
  });

  it('still tells the theme’s businesses about an event with no venue', async () => {
    const { service, store, facts: all } = harness();
    all.set(EVENT, facts({ venueBusinessId: null, themeProductIds: [LOAF] }));

    expect(await service.onTrigger(EVENT, 'confirmed')).toBeNull();
    expect([...store.notices.values()].map((n) => n.businessId)).toEqual([BAKERY]);
  });
});

describe('the venue binding follows the event (event.updated, event.cancelled)', () => {
  it('withdraws the booking and releases its capacity when the event is cancelled', async () => {
    const { service, store, threads, bus } = harness();
    const booking = await service.onTrigger(EVENT, 'confirmed');
    store.rows.set(booking!.id, {
      ...store.rows.get(booking!.id)!,
      status: 'accepted',
      capacityBlocked: true,
    });

    await service.cancelForEvent(EVENT, 'the event was cancelled', ORGANIZER);

    expect(store.rows.get(booking!.id)).toMatchObject({
      status: 'cancelled',
      capacityBlocked: false,
    });
    expect(threads.lines.at(-1)?.body).toBe(
      'This venue request was withdrawn: the event was cancelled.',
    );
    expect(statusesPublished(bus)).toEqual(['requested', 'cancelled']);
  });

  it('withdraws and re-requests when the event moves to another venue', async () => {
    const { service, store, facts: all } = harness();
    const first = await service.onTrigger(EVENT, 'confirmed');
    all.set(EVENT, facts({ venueBusinessId: OTHER_VENUE, themeProductIds: [] }));

    const second = await service.reconcile(EVENT, ORGANIZER);

    expect(store.rows.get(first!.id)?.status).toBe('cancelled');
    expect(second).toMatchObject({ businessId: OTHER_VENUE, status: 'requested' });
  });

  it('withdraws and re-requests when the slot changes, and leaves a matching booking alone', async () => {
    const { service, store, facts: all } = harness();
    const first = await service.onTrigger(EVENT, 'confirmed');

    expect((await service.reconcile(EVENT, ORGANIZER))?.id).toBe(first?.id);

    all.set(EVENT, facts({ durationMin: 180 }));
    const moved = await service.reconcile(EVENT, ORGANIZER);
    expect(store.rows.get(first!.id)?.status).toBe('cancelled');
    expect(moved?.slotEnd).toEqual(new Date(STARTS_AT.getTime() + 180 * 60_000));
  });

  it('requests a counter-proposed venue at once when the event carries reverifyVenue (P47)', async () => {
    const { service, store, facts: all } = harness();
    all.set(EVENT, facts({ state: 'PartiallyAccepted', venueBusinessId: OTHER_VENUE }));

    const booking = await service.reconcile(EVENT, ORGANIZER, { reverifyVenue: true });

    expect(booking).toMatchObject({ businessId: OTHER_VENUE, status: 'requested' });
    expect(store.rows.size).toBe(1);
  });

  it('never re-verifies an event that is not negotiating (P47)', async () => {
    const { service, store, facts: all } = harness();
    for (const status of ['cancelled', 'archived'] as const) {
      all.set(EVENT, facts({ status }));
      // oxlint-disable-next-line no-await-in-loop
      expect(await service.reconcile(EVENT, ORGANIZER, { reverifyVenue: true })).toBeNull();
    }
    all.set(EVENT, facts({ state: 'Expired' }));
    expect(await service.reconcile(EVENT, ORGANIZER, { reverifyVenue: true })).toBeNull();
    expect(store.rows.size).toBe(0);
  });

  it('does not request on an edit before the trigger point', async () => {
    const { service, store, facts: all } = harness();
    all.set(EVENT, facts({ state: 'Sent' }));

    expect(await service.reconcile(EVENT, ORGANIZER)).toBeNull();
    expect(store.rows.size).toBe(0);
  });

  it('withdraws the booking of an archived event', async () => {
    const { service, store, facts: all } = harness();
    const booking = await service.onTrigger(EVENT, 'confirmed');
    all.set(EVENT, facts({ status: 'archived' }));

    await service.reconcile(EVENT, ORGANIZER);
    expect(store.rows.get(booking!.id)?.status).toBe('cancelled');
  });
});

describe('VenueBookingTriggerListener', () => {
  it('routes each of the four events to the service by the envelope’s event id', async () => {
    const { service, store } = harness();
    const listener = new VenueBookingTriggerListener(service);

    await listener.onSent(envelope('event.sent'));
    expect(store.rows.size).toBe(0);

    await listener.onConfirmed(envelope('event.confirmed'));
    expect(store.active()).toHaveLength(1);

    await listener.onUpdated(envelope('event.updated'));
    // P47: the flag is read from the payload and nothing else.
    await listener.onUpdated({
      ...envelope('event.updated'),
      payload: { eventId: EVENT, change: 'schedule', reverifyVenue: true },
    });
    expect(store.active()).toHaveLength(1);

    await listener.onCancelled(envelope('event.cancelled'));
    expect(store.active()).toHaveLength(0);
  });

  it('never rethrows, so a failure cannot wedge the stream', async () => {
    const { service } = harness();
    const listener = new VenueBookingTriggerListener(service);
    const broken = Object.assign(Object.create(service) as typeof service, {
      onTrigger: async () => {
        throw new Error('database unreachable');
      },
    });

    await expect(
      new VenueBookingTriggerListener(broken).onConfirmed(envelope('event.confirmed')),
    ).resolves.toBeUndefined();
    await expect(
      listener.onConfirmed({
        ...envelope('event.confirmed'),
        subject: { type: 'x', id: 'y' },
        payload: {},
      }),
    ).resolves.toBeUndefined();
  });
});
