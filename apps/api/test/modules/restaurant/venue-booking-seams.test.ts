/**
 * The narrow seams P44 opened between modules, each held to what its header
 * promises:
 *
 * - `EVENT_BOOKINGS` counts the party as the organizer plus every participant
 *   who has not rejected, and names no contact;
 * - `VENUE_INDEX` asks `business_index` for venue-capable ids only;
 * - `VENUE_OCCUPANCY` is the store's overlap sum;
 * - erasure forgets who decided and keeps the decision;
 * - the organizer's route answers only the organizer;
 * - a raced `BUSINESS_THREADS` open returns the winner's thread.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventBookingsProvider } from '../../../src/modules/event/bookings/event-bookings.provider.js';
import { EventVenueBookingController } from '../../../src/modules/restaurant/event-venue-booking.controller.js';
import { RestaurantDataRightsContributor } from '../../../src/modules/restaurant/restaurant-data-rights.contributor.js';
import { VenueOccupancyProvider } from '../../../src/modules/restaurant/venue-occupancy.provider.js';
import { VenueIndexService } from '../../../src/modules/search/query/venue-index.service.js';
import { BusinessThreadsService } from '../../../src/modules/social/inbox/business-threads.service.js';
import { FakeEventStore, eventRow } from '../event/support/event-fakes.js';
import {
  EVENT,
  MANAGER,
  ORGANIZER,
  OTHER_EVENT,
  STARTS_AT,
  VENUE,
  bookingRow,
  harness,
} from './support/restaurant-fakes.js';

describe('EVENT_BOOKINGS', () => {
  it('counts the organizer once, plus every participant who has not rejected', async () => {
    const store = new FakeEventStore();
    store.seed(
      eventRow({
        id: EVENT,
        organizerUserId: ORGANIZER,
        venueBusinessId: VENUE,
        startsAt: STARTS_AT,
        durationMin: 90,
        state: 'Sent',
      }),
    );
    store.themeRows.set(EVENT, ['cccccccc-0000-4000-8000-00000000c001']);
    store.participantRows.set(EVENT, [
      { userId: ORGANIZER, status: 'Accepted' },
      { userId: null, status: 'Invited' },
      { userId: MANAGER, status: 'CounterProposed' },
      { userId: null, status: 'Rejected' },
    ] as never);

    const facts = await new EventBookingsProvider(store as never).factsFor(EVENT);

    expect(facts).toMatchObject({
      eventId: EVENT,
      state: 'Sent',
      organizerUserId: ORGANIZER,
      venueBusinessId: VENUE,
      durationMin: 90,
      partySize: 3,
      themeProductIds: ['cccccccc-0000-4000-8000-00000000c001'],
    });
    expect(JSON.stringify(facts)).not.toMatch(/email|phone/iu);
    expect(await new EventBookingsProvider(store as never).factsFor(OTHER_EVENT)).toBeUndefined();
  });
});

function venueIndex() {
  const search = vi.fn(async () => ({
    total: 2,
    hits: [
      { id: 'b', index: 'business', score: 1, sort: null, source: {}, highlight: {} },
      { id: 'a', index: 'business', score: 1, sort: null, source: {}, highlight: {} },
    ],
  }));
  const config = {
    get: async () => ({
      enabled: false,
      fuzziness: 'AUTO',
      prefixLength: 1,
      maxExpansions: 50,
      minTermLength: 4,
    }),
  };
  return { search, venues: new VenueIndexService({ search } as never, config as never) };
}

describe('VENUE_INDEX', () => {
  it('asks business_index for venue-capable listings and answers ids in its order', async () => {
    const { search, venues } = venueIndex();

    const ids = await venues.find({ limit: 5 });

    expect(ids).toEqual(['b', 'a']);
    const [indexes, body] = search.mock.calls[0] as unknown as [string[], Record<string, unknown>];
    expect(indexes).toEqual(['business']);
    expect(body).toMatchObject({
      size: 5,
      _source: false,
      query: { bool: { filter: [{ term: { venueCapable: true } }] } },
    });
  });

  it('adds capacity, category, radius and text, and sorts by distance from a centre', async () => {
    const { search, venues } = venueIndex();

    await venues.find({
      text: 'hall',
      center: { latitude: 51.5, longitude: -0.1 },
      radiusKm: 3,
      minCapacity: 20,
      categoryId: 'c1',
      limit: 10,
    });

    const body = (search.mock.calls[0] as unknown as [unknown, Record<string, never>])[1];
    expect(JSON.stringify(body)).toContain('"venueCapacity":{"gte":20}');
    expect(JSON.stringify(body)).toContain('"categoryIds":"c1"');
    expect(JSON.stringify(body)).toContain('"distance":"3km"');
    expect(JSON.stringify(body)).toContain('"minimum_should_match":1');
    expect(JSON.stringify(body)).toContain('_geo_distance');
  });
});

describe('VENUE_OCCUPANCY', () => {
  it('is the accepted places overlapping the slot, per venue', async () => {
    const { store } = harness();
    store.seed(bookingRow({ status: 'accepted', capacityBlocked: true, partySize: 12 }));
    store.seed(bookingRow({ eventId: OTHER_EVENT, status: 'requested', partySize: 30 }));

    const held = await new VenueOccupancyProvider(store as never).blockedPlaces(
      [VENUE],
      STARTS_AT,
      new Date(STARTS_AT.getTime() + 60_000),
    );
    expect(held.get(VENUE)).toBe(12);
  });
});

describe('RestaurantDataRightsContributor (AUTH-6)', () => {
  it('registers as `restaurant`, forgets who decided and keeps the decision', async () => {
    const { store } = harness();
    const decided = store.seed(
      bookingRow({ status: 'declined', decidedBy: MANAGER, decidedAt: STARTS_AT }),
    );
    const registry = { register: vi.fn() };
    // TASK-241d: the court payments erasure forgets and export lists — none here.
    const dataSource = {
      transaction: async <T>(run: (m: unknown) => Promise<T>) => run({ query: async () => [] }),
      query: async () => [],
    };
    // P81's reservations and waitlist: nothing of this person's here.
    const restaurant = {
      detachUser: async () => 0,
      forgetStaff: async () => 0,
      deletePartiesOfUser: async () => 0,
      reservationRowsOfUser: async () => [],
      waitlistRowsOfUser: async () => [],
    };
    // P85d's surveys: nothing of this person's here either.
    const surveys = { detachUser: async () => 0, surveysOfUser: async () => [] };
    // P97a's floor: who seated or set a table aside, forgotten; nothing here.
    const floor = { forgetStaff: vi.fn(async () => 0) };
    // P97b's guestbook and texts: nothing of this person's here either.
    const guests = {
      eraseUser: vi.fn(async () => ({ removed: 0, retained: 0 })),
      ofUser: async () => ({ profiles: [], texts: [] }),
    };
    // P98a's menus and ordering links: who last edited them, forgotten.
    const menus = { forgetStaff: vi.fn(async () => 0) };
    const ordering = { forgetStaff: vi.fn(async () => 0) };
    const contributor = new RestaurantDataRightsContributor(
      registry as never,
      dataSource as never,
      store as never,
      restaurant as never,
      surveys as never,
      floor as never,
      guests as never,
      menus as never,
      ordering as never,
    );
    contributor.onModuleInit();
    expect(registry.register).toHaveBeenCalledWith(expect.objectContaining({ name: 'restaurant' }));

    expect(await contributor.exportFor(MANAGER)).toEqual({
      venueBookingDecisions: [
        {
          bookingId: decided.id,
          eventId: EVENT,
          businessId: VENUE,
          status: 'declined',
          decidedAt: STARTS_AT.toISOString(),
        },
      ],
      reservations: [],
      waitlistParties: [],
      guestSurveys: [],
      guestProfiles: [],
      guestTexts: [],
      venueCourtPayments: [],
      venueLeagues: [],
    });

    expect(await contributor.erase(MANAGER)).toEqual({
      removed: { postgres: 0 },
      retained: { postgres: 1 },
    });
    expect(store.rows.get(decided.id)).toMatchObject({ status: 'declined', decidedBy: null });
    expect(floor.forgetStaff).toHaveBeenCalledWith(MANAGER, expect.anything());
    expect(menus.forgetStaff).toHaveBeenCalledWith(MANAGER, expect.anything());
    expect(ordering.forgetStaff).toHaveBeenCalledWith(MANAGER, expect.anything());
    expect(await contributor.erase(MANAGER)).toEqual({
      removed: { postgres: 0 },
      retained: { postgres: 0 },
    });
  });
});

describe('GET /events/:eventId/venue-booking', () => {
  it('answers the organizer and 404s anybody else', async () => {
    const { service, store } = harness();
    store.seed(bookingRow());
    const controller = new EventVenueBookingController(service);

    await expect(
      controller.get({ id: ORGANIZER } as never, { eventId: EVENT }),
    ).resolves.toMatchObject({ eventId: EVENT, status: 'requested' });
    await expect(
      controller.get({ id: MANAGER } as never, { eventId: EVENT }),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('BUSINESS_THREADS under a race', () => {
  it('returns the winner’s thread when the subject index refuses the insert', async () => {
    const winner = { id: 'conv-winner' };
    let lookups = 0;
    const store = {
      findBySubject: async () => (lookups++ === 0 ? null : winner),
      create: async () => {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      },
    };
    const inbox = { participantsFor: async () => [], teamOf: async () => [] };
    const messages = { appendSystem: vi.fn() };
    const service = new BusinessThreadsService(
      { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) } as never,
      store as never,
      inbox as never,
      messages as never,
      { conversationUpdated: vi.fn() } as never,
    );

    const opened = await service.openSystemThread({
      businessId: VENUE,
      customerId: ORGANIZER,
      subjectType: 'venue_booking',
      subjectId: 'x',
      title: 't',
      body: 'b',
    });

    expect(opened).toEqual({ conversationId: 'conv-winner', created: false });
    expect(messages.appendSystem).not.toHaveBeenCalled();
  });

  it('rethrows anything that is not the subject index, and swallows a failed line', async () => {
    const store = {
      findBySubject: async () => null,
      create: async () => {
        throw new Error('connection reset');
      },
    };
    const messages = {
      appendSystem: vi.fn(async () => {
        throw new Error('cassandra down');
      }),
    };
    const service = new BusinessThreadsService(
      { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) } as never,
      store as never,
      { participantsFor: async () => [] } as never,
      messages as never,
      { conversationUpdated: vi.fn() } as never,
    );

    await expect(
      service.openSystemThread({
        businessId: VENUE,
        customerId: ORGANIZER,
        subjectType: 'venue_booking',
        subjectId: 'x',
        title: 't',
        body: 'b',
      }),
    ).rejects.toThrow('connection reset');
    await expect(service.postSystemLine('c', 'line')).resolves.toBeUndefined();
  });
});
